import React from 'react';
import { FileText } from 'lucide-react';
import { WorkflowCard } from './ui/WorkflowCard';

export interface DutyManagerViewProps {
  processing: string | null;
  onDownloadCombinedReport: () => void;
  onDownloadMedicalPlans: () => void;
  onDownloadDrMounirOccupancy: () => void;
}

export function DutyManagerView({
  processing,
  onDownloadCombinedReport,
  onDownloadMedicalPlans,
  onDownloadDrMounirOccupancy,
}: DutyManagerViewProps) {
  const isDownloadingCombined = processing === 'Downloading Combined Sheet';
  const isDownloadingPlans = processing === 'Downloading Medical Plans';
  const isDownloadingDrMounir = processing === 'Downloading Dr. Mounir Occupancy Sheet';

  return (
    <section>
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
        <WorkflowCard
          title="Download Combined Sheet"
          description="Single Excel workbook containing formatted occupancy, entry, and exit sheets."
          icon={<FileText />}
          actionLabel={isDownloadingCombined ? 'Generating...' : 'Download combined'}
          onAction={onDownloadCombinedReport}
          disabled={!!processing}
          isLoading={isDownloadingCombined}
        />
        <WorkflowCard
          title="Medical Plans Sheet"
          description="Structured SBAR medical plans (تطورات الحالات) extracted from the debt source."
          icon={<FileText />}
          actionLabel={isDownloadingPlans ? 'Generating...' : 'Download medical plans'}
          onAction={onDownloadMedicalPlans}
          disabled={!!processing}
          isLoading={isDownloadingPlans}
        />
        <WorkflowCard
          title="Dr. Mounir Occupancy sheet"
          description="Formatted occupancy sheet (الاشغال) grouped by ICU units and floors for Dr. Mounir."
          icon={<FileText />}
          actionLabel={isDownloadingDrMounir ? 'Generating...' : 'Download sheet'}
          onAction={onDownloadDrMounirOccupancy}
          disabled={!!processing}
          isLoading={isDownloadingDrMounir}
        />
      </div>
    </section>
  );
}

export default DutyManagerView;
