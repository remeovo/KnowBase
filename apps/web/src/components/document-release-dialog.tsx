import { useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { RequestFailure } from '@/components/request-failure';
import { requestFailure, type RequestFailureInfo } from '@/lib/api-error';

export function DocumentReleaseDialog({
  title,
  description,
  label,
  initial,
  readOnly = false,
  onClose,
  onSave,
}: {
  title: string;
  description: string;
  label: string;
  initial: string;
  readOnly?: boolean;
  onClose: () => void;
  onSave?: (text: string) => Promise<void>;
}) {
  const [text, setText] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<RequestFailureInfo>();
  const save = async () => {
    if (!onSave || !text.trim()) return;
    setBusy(true);
    setFailure(undefined);
    try {
      await onSave(text);
      onClose();
    } catch (error) {
      setFailure(requestFailure(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <Textarea
          aria-label={label}
          value={text}
          readOnly={readOnly}
          onChange={(event) => setText(event.target.value)}
          className={`font-mono text-xs ${label === '驳回原因' ? 'min-h-24' : 'min-h-[40vh]'}`}
        />
        {failure && <RequestFailure title="操作未完成" failure={failure} />}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            {onSave ? '取消' : '关闭'}
          </Button>
          {onSave && (
            <Button onClick={() => void save()} disabled={busy || !text.trim()}>
              {label === '驳回原因' ? '确认驳回' : '保存新版草稿'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
