import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api';
import { leaveTypes, today } from '../format';
import { Alert, Panel } from './ui';
import { t } from '../i18n';

export default function LeaveForm({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const [start, setStart] = useState(today);
  const [end, setEnd] = useState(today);
  const create = useMutation({
    mutationFn: (body: object) => api('/leaves', body),
    onSuccess: () => { void queryClient.invalidateQueries(); onClose(); },
  });
  return (
    <Panel title={t('Nouvelle demande de congé')} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => {
        e.preventDefault();
        create.mutate(Object.fromEntries(new FormData(e.currentTarget)));
      }}>
        <Alert>{create.error?.message}</Alert>
        <label className="block"><span className="label">{t('Type')}</span>
          <select className="input" name="type">
            {Object.entries(leaveTypes).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="block"><span className="label">{t('Du')}</span>
            <input className="input" type="date" name="startDate" required value={start}
              onChange={(e) => { setStart(e.target.value); if (end < e.target.value) setEnd(e.target.value); }} />
          </label>
          <label className="block"><span className="label">{t('Au')}</span>
            <input className="input" type="date" name="endDate" required min={start} value={end} onChange={(e) => setEnd(e.target.value)} />
          </label>
        </div>
        <label className="block"><span className="label">{t('Motif (facultatif)')}</span>
          <textarea className="input py-2.5" name="reason" rows={3} maxLength={300} />
        </label>
        <p className="text-sm text-muted">{t('Les week-ends et les jours fériés ne sont pas décomptés.')}</p>
        <button className="btn-primary w-full" disabled={create.isPending}>{t('Envoyer la demande')}</button>
      </form>
    </Panel>
  );
}
