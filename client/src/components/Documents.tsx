import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, download } from '../api';
import { fullDate } from '../format';
import { Alert, Loaded } from './ui';
import { t } from '../i18n';

interface Document { id: string; name: string; size: number; createdAt: string; canDelete: boolean }

const MAX_SIZE = 2 * 1024 * 1024;
const size = (bytes: number) => (bytes < 1024 * 1024 ? t('{n} Ko', { n: Math.ceil(bytes / 1024) }) : t('{n} Mo', { n: (bytes / 1048576).toFixed(1) }));

export default function Documents({ employeeId }: { employeeId: string }) {
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState<string | null>(null);
  const query = useQuery({ queryKey: ['documents', employeeId], queryFn: () => api<Document[]>(`/documents/employee/${employeeId}`) });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['documents', employeeId] });
  const add = useMutation({
    mutationFn: (file: File) => {
      if (file.size > MAX_SIZE) throw new Error(t('Fichier trop lourd : 2 Mo au maximum.'));
      return api(`/documents/employee/${employeeId}`, file, 'POST', { 'X-Nom-Fichier': encodeURIComponent(file.name) });
    },
    onSuccess: refresh,
  });
  const remove = useMutation({ mutationFn: (id: string) => api(`/documents/${id}`, undefined, 'DELETE'), onSettled: refresh });
  const open = useMutation({ mutationFn: (d: Document) => download(`/documents/${d.id}`, d.name) });

  return (
    <div className="space-y-3">
      <Alert>{add.error?.message ?? remove.error?.message ?? open.error?.message}</Alert>
      <Loaded query={query}>{(list) => list.length === 0 ? <p className="text-sm text-muted">{t('Aucun document.')}</p> : (
        <ul className="divide-y divide-line">
          {list.map((d) => (
            <li key={d.id} className="flex items-center justify-between gap-3 py-2.5">
              <div className="min-w-0">
                <button type="button" className="block max-w-full cursor-pointer truncate text-start font-semibold text-brand-strong hover:underline" onClick={() => open.mutate(d)}>{d.name}</button>
                <p className="text-xs text-muted">{size(d.size)} · {fullDate(d.createdAt.slice(0, 10))}</p>
              </div>
              {d.canDelete && (
                <button type="button" className="btn-danger !min-h-10 shrink-0" disabled={remove.isPending}
                  onBlur={() => setConfirming(null)}
                  onClick={() => (confirming === d.id ? remove.mutate(d.id) : setConfirming(d.id))}>
                  {confirming === d.id ? t('Confirmer') : t('Supprimer')}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}</Loaded>
      <label className="btn-ghost w-full focus-within:outline-2 focus-within:outline-brand">
        {add.isPending ? t('Envoi…') : t('Ajouter un document')}
        <input type="file" className="sr-only" accept=".pdf,.jpg,.jpeg,.png,.docx" disabled={add.isPending}
          onChange={(e) => { const file = e.target.files?.[0]; if (file) add.mutate(file); e.target.value = ''; }} />
      </label>
      <p className="text-xs text-muted">{t('PDF, JPEG, PNG ou Word, 2 Mo au maximum.')}</p>
    </div>
  );
}
