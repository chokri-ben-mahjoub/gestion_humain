import { useMutation } from '@tanstack/react-query';
import { download } from '../api';
import { t } from '../i18n';
import Icon from './Icon';
import { Alert } from './ui';

export default function ExportButton({ path, filename, label = t('Excel') }: { path: string; filename: string; label?: string }) {
  const get = useMutation({ mutationFn: () => download(path, filename) });
  return (
    <>
      <button type="button" className="btn-ghost" disabled={get.isPending} onClick={() => get.mutate()}>
        <Icon name="download" className="size-4" />{label}
      </button>
      <Alert>{get.error?.message}</Alert>
    </>
  );
}
