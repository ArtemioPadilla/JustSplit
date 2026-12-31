import * as React from 'react';

import { DownloadTrigger } from '@/components/ui/download-trigger';
import { settlementsToCSV, type CsvNamedEvent, type CsvNamedUser } from '@/domain/csvExport';
import { ensureCSVExtension, sanitizeFilename } from '@/domain/fileUtils';
import type { Settlement } from '@/schemas/settlement';
import { notifyError } from '@/stores/notifications';

/** So Excel renders accented names correctly — the BOM lives in the Blob only (same as `ExportCsvButton`). */
const UTF8_BOM = '﻿';

export interface ExportSettlementsCsvButtonProps {
  /** Payments to export, already narrowed to the scope the caller shows (all, or one event). */
  settlements: Settlement[];
  users: CsvNamedUser[];
  events: CsvNamedEvent[];
  filename: string;
  label?: string;
  disabled?: boolean;
}

/**
 * Exports the payments next to the expenses export, so a spreadsheet can net them against the expenses and
 * reproduce the balances the Settlements page shows (B21c).
 */
export function ExportSettlementsCsvButton({
  settlements,
  users,
  events,
  filename,
  label = 'Export payments as CSV',
  disabled,
}: ExportSettlementsCsvButtonProps) {
  const handleExport = React.useCallback(async () => {
    return new Blob([UTF8_BOM, settlementsToCSV(settlements, users, events)], {
      type: 'text/csv;charset=utf-8',
    });
  }, [settlements, users, events]);

  const handleError = React.useCallback((error: Error) => {
    notifyError('Could not export CSV', { description: error.message });
  }, []);

  return (
    <DownloadTrigger
      onExport={handleExport}
      filename={ensureCSVExtension(sanitizeFilename(filename))}
      label={label}
      onError={handleError}
      disabled={disabled}
    />
  );
}
