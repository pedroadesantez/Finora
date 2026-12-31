/** Everything that opens over a page rises from the bottom, where the thumb is. */
export const overlayClass =
  'fixed inset-0 bg-[#06100d]/60 data-[state=closed]:animate-fade-out data-[state=open]:animate-fade-in';
export const sheetClass =
  'fixed inset-x-0 bottom-0 mx-auto w-full max-w-lg rounded-t-[1.75rem] bg-surface outline-none data-[state=closed]:animate-sheet-out data-[state=open]:animate-sheet-in';
