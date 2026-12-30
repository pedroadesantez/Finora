import { inApp, saveInApp } from './native';

export const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export function download(name: string, type: string, data: BlobPart) {
  if (inApp()) {
    void saveInApp(name, type, data);
    return;
  }
  const url = URL.createObjectURL(new Blob([data], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  // The browser has started the download by then.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
/** A name that every system accepts for a file. */
export const fileName = (name: string) => name.replace(/[\\/:*?"<>|]/g, '-').trim() || 'workbook';
