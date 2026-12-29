import { X } from 'lucide-react';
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

let nextId = 0;
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Item[]>([]);
  const show = useCallback((message: string, kind: Item['kind'] = 'success') => {
    setItems((current) => [...current.slice(-2), { id: nextId++, message, kind }]);
  }, []);
  return (
    <ToastContext value={show}>
      <Toast.Provider duration={5000}>
        {children}
        {items.map((item) => (
          <Toast.Root
            key={item.id}
            type={item.kind === 'error' ? 'foreground' : 'background'}
            onOpenChange={(open) => {
              if (!open) setItems((current) => current.filter(({ id }) => id !== item.id));
            }}
            className={cx(
              'flex items-center gap-3 rounded-lg py-2 pr-1 pl-4 shadow-lg',
              item.kind === 'error' ? 'bg-danger text-on-danger' : 'bg-ink text-canvas',
            )}
          >
            <Toast.Description className="flex-1 font-medium">{item.message}</Toast.Description>
            <Toast.Close
              aria-label="Dismiss"
              className="grid size-10 place-items-center rounded-lg"
            >
              <X size={18} aria-hidden />
            </Toast.Close>
          </Toast.Root>
        ))}
        <Toast.Viewport className="fixed right-4 bottom-4 z-50 flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2" />
      </Toast.Provider>
    </ToastContext>
  );
}
