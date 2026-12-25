import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { ask } from './Confirmation';
import { Alert, Avatar, usePhotos } from './ui';
import { t } from '../i18n';

/** Recadre au carré et réduit l'image avant l'envoi. */
async function shrink(file: File): Promise<string> {
  const image = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => {
    throw new Error(t('Image illisible. Choisissez une photo JPEG ou PNG.'));
  });
  const side = Math.min(image.width, image.height);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 320;
  const context = canvas.getContext('2d')!;
  context.fillStyle = '#fff';
  context.fillRect(0, 0, 320, 320);
  context.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, 320, 320);
  image.close();
  return canvas.toDataURL('image/jpeg', 0.82);
}

export default function PhotoPicker({ id, name }: { id: string; name: string }) {
  const queryClient = useQueryClient();
  const has = Boolean(usePhotos().data?.[id]);
  const save = useMutation({
    mutationFn: async (file: File | null) => api(`/employees/${id}/photo`, { photo: file && await shrink(file) }, 'PUT'),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['photos'] }),
  });
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-4">
        <Avatar name={name} id={id} className="size-24 text-2xl" />
        <div className="flex flex-col items-start gap-2">
          <label className="btn-ghost focus-within:outline-2 focus-within:outline-brand">
            {save.isPending ? t('Envoi…') : has ? t('Changer la photo') : t('Ajouter une photo')}
            <input type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" disabled={save.isPending}
              onChange={(e) => { const file = e.target.files?.[0]; if (file) save.mutate(file); e.target.value = ''; }} />
          </label>
          {has && <button type="button" className="cursor-pointer text-sm font-semibold text-muted underline" onClick={() => ask({ title: t('Retirer la photo ?'), detail: name, action: t('Retirer'), run: () => save.mutate(null) })}>{t('Retirer la photo')}</button>}
        </div>
      </div>
      <Alert>{save.error?.message}</Alert>
    </div>
  );
}
