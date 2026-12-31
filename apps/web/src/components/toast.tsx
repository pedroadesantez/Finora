import { Check, CircleAlert, X } from 'lucide-react';
import { Toast } from 'radix-ui';
import { createContext, use, useCallback, useState, type ReactNode } from 'react';
import { cx } from '../lib/util';

interface Item {
  id: number;
  message: string;
  kind: 'success' | 'error';
}
const ToastContext = createContext<(message: string, kind?: Item['kind']) => void>(() => {});
export const useToast = () => use(ToastContext);

/** Leaves time for the message to slide away. */
const LEAVING = 180;

let nextId = 0;
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Item[]>([]);
  const show = useCallback((message: string, kind: Item['kind'] = 'success') => {
    setItems((current) => [...current.slice(-2), { id: nextId++, message, kind }]);
  }, []);
  return (
    <ToastContext value={show}>
      <Toast.Provider duration={5000} swipeDirection="down" swipeThreshold={24}>
        {children}
        {items.map(({ id, message, kind }) => {
          const failed = kind === 'error';
          const Icon = failed ? CircleAlert : Check;
          return (
            <Toast.Root
              key={id}
              type={failed ? 'foreground' : 'background'}
              onOpenChange={(open) => {
                if (open) return;
                setTimeout(
                  () => setItems((current) => current.filter((item) => item.id !== id)),
                  LEAVING,
                );
              }}
              className={cx(
                'flex touch-none items-center gap-3 rounded-panel border bg-surface py-2 pr-1.5 pl-3 text-ink shadow-float',
                'data-[state=closed]:animate-toast-out data-[state=open]:animate-toast-in',
                'data-[swipe=cancel]:translate-y-0 data-[swipe=cancel]:transition-transform data-[swipe=move]:translate-y-(--radix-toast-swipe-move-y)',
                failed ? 'border-danger/50' : 'border-line',
              )}
            >
              <span
                aria-hidden
                className={cx(
                  'grid size-9 shrink-0 place-items-center rounded-full',
                  failed ? 'bg-danger-soft text-danger' : 'bg-accent text-on-accent',
                )}
              >
                <Icon size={18} strokeWidth={failed ? 2 : 2.75} />
              </span>
              <Toast.Description className="min-w-0 flex-1 font-medium break-words">
                {message}
              </Toast.Description>
              <Toast.Close
                aria-label="Dismiss"
                className="grid size-11 shrink-0 place-items-center rounded-full text-muted active:bg-sunken"
              >
                <X size={18} aria-hidden />
              </Toast.Close>
            </Toast.Root>
          );
        })}
        <Toast.Viewport className="fixed inset-x-4 bottom-24 z-50 mx-auto flex max-w-md flex-col gap-2 outline-none" />
      </Toast.Provider>
    </ToastContext>
  );
}
