import { Copy } from 'lucide-react';
import { Button, Input, useToast } from './index.tsx';

export function CopyBox({ value, label }: { value: string; label: string }) {
  const { notify } = useToast();
  return (
    <div className="row" style={{ flexWrap: 'nowrap' }}>
      <Input readOnly aria-label={label} value={value} onFocus={(e) => e.target.select()} />
      <Button
        icon={Copy}
        onClick={() =>
          navigator.clipboard.writeText(value).then(
            () => notify('Copied'),
            () => notify('Select the text and copy it'),
          )
        }
      >
        Copy
      </Button>
    </div>
  );
}
