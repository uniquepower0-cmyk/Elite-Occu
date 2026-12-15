import { describe, expect, it } from 'vitest';
import { STATE_AND_APP_SETTINGS_PATHS } from './cpuOptimizationHelpers.js';
import {
  HEARTBEAT_INTERVAL_MS,
  RUNNERS_REFRESH_INTERVAL_MS,
  STALE_RUNNER_MS,
  SyncSupervisor,
} from './syncSupervisor.js';

function createMockSupabase(initialNodes: Record<string, { data: any; updated_at: string }>) {
  const nodes: Record<string, { data: any; updated_at: string }> = {};
  for (const [k, v] of Object.entries(initialNodes)) {
    nodes[k] = { data: structuredClone(v.data), updated_at: v.updated_at };
  }
  const queryLog: Array<{ op: 'select' | 'upsert'; path: string; select?: string }> = [];

  const mock = {
    from(table: string) {
      if (table !== 'rtdb_nodes') throw new Error(`Unexpected table: ${table}`);
      return {
        select(cols: string) {
          return {
            eq(_col: string, path: string) {
              return {
                async maybeSingle() {
                  queryLog.push({ op: 'select', path, select: cols });
                  const row = nodes[path];
                  if (!row) return { data: null, error: null };
                  if (cols.trim() === 'updated_at') {
                    return { data: { updated_at: row.updated_at }, error: null };
                  }
                  return { data: { data: structuredClone(row.data), updated_at: row.updated_at }, error: null };
                },
              };
            },
          };
        },
        upsert(payload: any) {
          const items = Array.isArray(payload) ? payload : [payload];
          for (const item of items) {
            queryLog.push({ op: 'upsert', path: item.path });
            nodes[item.path] = {
              data: structuredClone(item.data),
              updated_at: item.updated_at || new Date().toISOString(),
            };
          }
          return {
            async select(_cols: string) {
              return { data: items.map((i: any) => ({ updated_at: i.updated_at })), error: null };
            },
          };
        },
      };
    },
  };

  return { mock, nodes, queryLog };
}

describe('Supabase Egress Optimization Invariants', () => {
  it('includes state/or_transfer_monitor in STATE_AND_APP_SETTINGS_PATHS for 2-stage loadData diffing', () => {
    expect(STATE_AND_APP_SETTINGS_PATHS).toContain('state/or_transfer_monitor');
  });

  it('SyncSupervisor skips full settings/sync_control and settings/sync_runners payload reads when updated_at is unchanged', async () => {
    const freshHb = new Date().toISOString();
    const { mock, nodes, queryLog } = createMockSupabase({
      'settings/sync_control': {
        updated_at: '2026-12-15T10:00:00Z',
        data: { paused: false, desiredState: 'running', maxRunners: 3, runNowRequestId: 1, restartRequestId: 0 },
      },
      'settings/sync_runners': {
        updated_at: '2026-12-15T10:00:00Z',
        data: {
          runners: [
            {
              runnerId: 'android-1',
              hostname: 'phone',
              platform: 'linux',
              osLabel: 'Android',
              pid: 1,
              startedAt: freshHb,
              lastHeartbeatAt: freshHb,
              onPremReachable: true,
              status: 'running',
              childPid: null,
              restartCount: 0,
              lastCycleStartedAt: null,
              lastSuccessAt: freshHb,
              lastError: null,
              nextRunEta: null,
              pendingDischarge: {
                lastCheckedAt: null,
                totalDetected: 0,
                addedCount: 0,
                skippedDialysisCount: 0,
                skippedErCount: 0,
                skippedAlreadyDischargedCount: 0,
                recentCases: [],
              },
            },
          ],
          logs: Array.from({ length: 150 }, (_, i) => ({
            id: i,
            timestamp: freshHb,
            level: 'info',
            message: `Log line ${i}`,
            runnerId: 'android-1',
            platform: 'linux',
          })),
        },
      },
    });

    const supervisor = new SyncSupervisor(mock);

    // 1. Initial warm-up reads full payload once
    const first = await supervisor.getRunnerHealthSummary();
    expect(first.control.paused).toBe(false);
    expect(first.runners).toHaveLength(1);
    const fullReadsAfterFirst = queryLog.filter((q) => q.op === 'select' && q.select?.includes('data'));
    expect(fullReadsAfterFirst).toHaveLength(2);

    // 2. Second poll with unchanged updated_at MUST NOT read full data (only 40B updated_at checks)
    queryLog.length = 0;
    const second = await supervisor.getRunnerHealthSummary();
    expect(second.control.paused).toBe(false);
    expect(second.runners).toHaveLength(1);
    expect(queryLog.filter((q) => q.op === 'select' && q.select?.includes('data'))).toHaveLength(0);
    expect(queryLog.filter((q) => q.op === 'select' && q.select === 'updated_at')).toHaveLength(2);

    // 3. When admin pauses sync (updated_at advances), next poll MUST fetch fresh data immediately
    queryLog.length = 0;
    nodes['settings/sync_control'] = {
      updated_at: '2026-12-15T10:01:00Z',
      data: { paused: true, desiredState: 'paused', maxRunners: 3, runNowRequestId: 1, restartRequestId: 0 },
    };
    const third = await supervisor.getRunnerHealthSummary();
    expect(third.control.paused).toBe(true);
    expect(queryLog.filter((q) => q.path === 'settings/sync_control' && q.select?.includes('data'))).toHaveLength(1);
    // settings/sync_runners did NOT change, so it MUST still skip full log download!
    expect(queryLog.filter((q) => q.path === 'settings/sync_runners' && q.select?.includes('data'))).toHaveLength(0);
  });

  it('SyncSupervisor.saveControlState forces a fresh read before writing and caches the new updated_at', async () => {
    const { mock, nodes, queryLog } = createMockSupabase({
      'settings/sync_control': {
        updated_at: '2026-12-15T10:00:00Z',
        data: { paused: false, desiredState: 'running', maxRunners: 3, runNowRequestId: 10, restartRequestId: 0 },
      },
    });
    const supervisor = new SyncSupervisor(mock);
    await supervisor.loadControlState();

    // Simulate external change without touching updated_at check cache
    nodes['settings/sync_control'].data.runNowRequestId = 99;
    queryLog.length = 0;

    await supervisor.saveControlState({ paused: true, desiredState: 'paused' });
    // Must have forced a fresh select('data, updated_at') before writing, preserving runNowRequestId=99
    expect(nodes['settings/sync_control'].data.runNowRequestId).toBe(99);
    expect(nodes['settings/sync_control'].data.paused).toBe(true);
    expect(queryLog.some((q) => q.op === 'select' && q.select?.includes('data'))).toBe(true);
    expect(queryLog.some((q) => q.op === 'upsert' && q.path === 'settings/sync_control')).toBe(true);
  });

  it('uses 4-min keep-alive heartbeat, 10-min stale threshold, and 10-min runners refresh interval', () => {
    expect(HEARTBEAT_INTERVAL_MS).toBe(240_000);
    expect(STALE_RUNNER_MS).toBe(600_000);
    expect(RUNNERS_REFRESH_INTERVAL_MS).toBe(600_000);
  });

  it('SyncSupervisor.publishHeartbeat throttles unchanged writes within 4 min and skips full read-back when updated_at matches', async () => {
    const freshHb = new Date().toISOString();
    const { mock, nodes, queryLog } = createMockSupabase({
      'settings/sync_runners': {
        updated_at: freshHb,
        data: { runners: [], logs: [] },
      },
    });
    const supervisor = new SyncSupervisor(mock);

    // 1. First publish writes immediately (initial state)
    await supervisor.publishHeartbeat();
    expect(queryLog.filter((q) => q.op === 'upsert' && q.path === 'settings/sync_runners')).toHaveLength(1);

    // 2. Immediate repeat with unchanged state & no new logs MUST skip upsert completely (0 writes, 0 reads)
    queryLog.length = 0;
    await supervisor.publishHeartbeat();
    expect(queryLog).toHaveLength(0);

    // 3. Forced publish (e.g. state/event or keep-alive timer) writes immediately AND skips full data read-back
    //    because settings/sync_runners.updated_at still matches our own last write
    queryLog.length = 0;
    await supervisor.publishHeartbeat({ force: true });
    expect(queryLog.filter((q) => q.op === 'upsert' && q.path === 'settings/sync_runners')).toHaveLength(1);
    expect(queryLog.filter((q) => q.op === 'select' && q.select?.includes('data'))).toHaveLength(0);

    // 4. When another runner updates settings/sync_runners (updated_at advances) and refresh is due,
    //    publishHeartbeat checks updated_at first and then reads full data to merge the other runner
    nodes['settings/sync_runners'] = {
      updated_at: '2099-01-01T00:00:00.000Z',
      data: {
        runners: [
          {
            runnerId: 'win-other-1',
            hostname: 'win-box',
            platform: 'windows',
            osLabel: 'Windows',
            pid: 2,
            startedAt: freshHb,
            lastHeartbeatAt: new Date().toISOString(),
            onPremReachable: true,
            status: 'running',
            childPid: null,
            restartCount: 0,
            lastCycleStartedAt: null,
            lastSuccessAt: freshHb,
            lastError: null,
            nextRunEta: null,
            pendingDischarge: {
              lastCheckedAt: null,
              totalDetected: 0,
              addedCount: 0,
              skippedDialysisCount: 0,
              skippedErCount: 0,
              skippedAlreadyDischargedCount: 0,
              recentCases: [],
            },
          },
        ],
        logs: [],
      },
    };
    (supervisor as any).lastRunnersFetchMs = 0;
    queryLog.length = 0;
    await supervisor.publishHeartbeat({ force: true });
    expect(queryLog.some((q) => q.op === 'select' && q.select === 'updated_at')).toBe(true);
    expect(queryLog.some((q) => q.op === 'select' && q.select?.includes('data'))).toBe(true);
    expect(nodes['settings/sync_runners'].data.runners.some((r: any) => r.runnerId === 'win-other-1')).toBe(true);
  });
});
