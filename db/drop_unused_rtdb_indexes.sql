-- Drop unused 30 MB GIN index (idx_scan = 0) and redundant B-tree path index
-- (covered by idx_rtdb_nodes_path_covering) on public.rtdb_nodes.
DROP INDEX IF EXISTS public.idx_rtdb_nodes_data;
DROP INDEX IF EXISTS public.idx_rtdb_nodes_path_pattern;
