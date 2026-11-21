import './style.css';
import { startApp } from './app';
import { toast } from './ui/toasts';

startApp().catch((err: unknown) => {
  console.error(err);
  toast({
    kind: 'error',
    text: `Startup failed: ${err instanceof Error ? err.message : String(err)}`,
  });
});
