import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type Leave } from '../api';
import { leaveStatuses, leaveTypes, period } from '../format';
import { ask } from './Confirmation';
import Icon from './Icon';
import { Alert, Avatar, Badge, type Tone } from './ui';
import { t } from '../i18n';

const tone: Record<Leave['status'], Tone> = { en_attente: 'warn', approuve: 'good', refuse: 'bad', annule: 'neutral' };

export default function LeaveCard({ leave, mine }: { leave: Leave; mine?: boolean }) {
  const queryClient = useQueryClient();
  const [comment, setComment] = useState('');
  const act = useMutation({
    mutationFn: ({ path, body }: { path: string; body: object }) => api(`/leaves/${leave.id}/${path}`, body),
    onSettled: () => queryClient.invalidateQueries(),
  });
  return (
    <li className="card">
      <div className="flex items-start gap-3">
        {!mine && <Avatar name={leave.employee} id={leave.employeeId} />}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-extrabold">{mine ? leaveTypes[leave.type] : leave.employee}</p>
            <Badge tone={tone[leave.status]}>{leaveStatuses[leave.status]}</Badge>
          </div>
          <p className="text-sm text-muted">{!mine && `${leaveTypes[leave.type]} · `}{period(leave.startDate, leave.endDate)} · <b className="text-ink">{t('{n} j', { n: leave.days })}</b></p>
          {leave.reason && <p className="mt-2 text-sm">{leave.reason}</p>}
          {leave.decidedBy && (
            <p className="mt-2 text-sm text-muted">{t('Traité par {name}', { name: leave.decidedBy })}{leave.decisionComment && ` : « ${leave.decisionComment} »`}</p>
          )}
        </div>
      </div>
      <Alert>{act.error?.message}</Alert>
      {leave.canDecide && (
        <div className="mt-3 flex flex-col gap-2 sm:flex-row">
          <input className="input flex-1" placeholder={t('Commentaire (facultatif)')} aria-label={t('Commentaire')} value={comment} maxLength={300} onChange={(e) => setComment(e.target.value)} />
          <div className="grid grid-cols-2 gap-2">
            <button type="button" className="btn-danger" disabled={act.isPending}
              onClick={() => ask({ title: t('Refuser cette demande ?'), detail: `${`${leave.employee} · ${period(leave.startDate, leave.endDate)}`} — ${t('La décision est définitive et ne pourra pas être modifiée.')}`, action: t('Refuser'), run: () => act.mutate({ path: 'decision', body: { decision: 'refuse', comment } }) })}><Icon name="close" className="size-4" />{t('Refuser')}</button>
            <button type="button" className="btn-primary" disabled={act.isPending}
              onClick={() => act.mutate({ path: 'decision', body: { decision: 'approuve', comment } })}><Icon name="check" className="size-4" />{t('Valider')}</button>
          </div>
        </div>
      )}
      {mine && leave.status === 'en_attente' && (
        <button type="button" className="btn-ghost mt-3" disabled={act.isPending}
          onClick={() => ask({ title: t('Annuler cette demande ?'), detail: t('Pour la reprendre, il faudra en créer une nouvelle.'), action: t('Annuler la demande'), run: () => act.mutate({ path: 'cancel', body: {} }) })}>{t('Annuler la demande')}</button>
      )}
    </li>
  );
}
