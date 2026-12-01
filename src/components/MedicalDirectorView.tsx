import React from 'react';
import { FileSpreadsheet, FileText } from 'lucide-react';
import { WorkflowCard } from './ui/WorkflowCard';

export interface MedicalDirectorViewProps {
  processing: string | null;
  onDownloadCombinedReport: () => void;
  onDownloadMedicalPlans: () => void;
}

export function MedicalDirectorView({
  processing,
  onDownloadCombinedReport,
  onDownloadMedicalPlans,
}: MedicalDirectorViewProps) {
  const isDownloadingCombined = processing === 'Downloading Medical Director & Inpatient Manager Combined Report';
  const isDownloadingPlans = processing === 'Downloading Medical Plans';

  return (
    <section>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        <WorkflowCard
          title="Combined Inpatient & Medical Director Sheet"
          description="Single workbook with formatted occupancy, inpatient summary, closed units summary, patients by specialty, and length of stay."
          icon={<FileSpreadsheet />}
          actionLabel={isDownloadingCombined ? 'Generating combined report...' : 'Download combined workbook'}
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
      </div>
    </section>
  );
}

export default MedicalDirectorView;
