/**
 * Talks to the Android app in apps/android, which shows these pages. In a browser all of this does
 * what the browser does by itself.
 */
interface NativeApp {
  postMessage(message: string): void;
}
declare global {
  interface Window {
    FinoraApp?: NativeApp;
    finoraBack?: () => 'closed' | 'leave' | 'back';
  }
}

const send = (message: object) => window.FinoraApp?.postMessage(JSON.stringify(message));
export const inApp = () => window.FinoraApp !== undefined;

export function printPage() {
  if (inApp()) send({ type: 'print', name: document.title });
  else window.print();
}

/** The bars of the phone around the page take its color. */
export function showTheme(dark: boolean, own?: string) {
  if (!inApp()) return;
  const canvas =
    own ?? getComputedStyle(document.documentElement).getPropertyValue('--canvas').trim();
  // The build shortens #ffffff to #fff, which Android does not read.
  const color = canvas.replace(/^#(\w)(\w)(\w)$/, '#$1$1$2$2$3$3');
  send({ type: 'theme', color, dark });
}

export async function saveInApp(name: string, mime: string, data: BlobPart) {
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error('The file could not be read'));
    reader.readAsDataURL(new Blob([data]));
  });
  send({ type: 'save', name, mime, data: url.slice(url.indexOf(',') + 1) });
}

/** Android's Back button closes an open panel before it leaves the page. */
export function answerBackButton() {
  window.finoraBack = () => {
    if (document.querySelector('[role=dialog], [role=alertdialog], [role=menu]')) {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
      return 'closed';
    }
    return ['/', '/sign-in'].includes(window.location.pathname) ? 'leave' : 'back';
  };
}
