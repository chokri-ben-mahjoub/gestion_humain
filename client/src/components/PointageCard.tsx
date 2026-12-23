import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Entry, type TimeclockSettings } from '../api';
import { attendanceStatuses } from '../format';
import { Alert, Loaded } from './ui';
import { t } from '../i18n';

export default function PointageCard() {
  const queryClient = useQueryClient();
  const me = useQuery({ queryKey: ['attendance', 'me'], queryFn: () => api<{ today: Entry | null; appClock?: TimeclockSettings['appClock'] }>('/attendance/me') });
  const point = useMutation({
    mutationFn: ({ path, body }: { path: string; body?: object }) => api(`/attendance/${path}`, body ?? {}),
    onSettled: () => queryClient.invalidateQueries(),
  });
  return (
    <section className="card">
      <h2 className="mb-3 text-lg font-extrabold">{t('Mon pointage')}</h2>
      <Loaded query={me}>{({ today, appClock = 'tous' }) => (
        <div className="space-y-3">
          <Alert>{point.error?.message}</Alert>
          {today && (
            <p className="rounded-2xl bg-soft p-4">
              <span className="block text-sm font-bold text-muted">{attendanceStatuses[today.status!]}</span>
              <span className="font-display text-2xl font-extrabold">{today.checkIn || today.checkOut ? <>{today.checkIn ?? '…'} <span className="text-muted">{t('→')}</span> {today.checkOut ?? '…'}</> : t('Aucune heure')}</span>
            </p>
          )}
          {!today && (
            <>
              {appClock === 'tous' && (
                <button type="button" className="btn-primary w-full" disabled={point.isPending}
                  onClick={() => point.mutate({ path: 'check-in' })}>{t('Pointer mon arrivée')}</button>
              )}
              {appClock !== 'aucun' && (
                <button type="button" className="btn-ghost w-full" disabled={point.isPending}
                  onClick={() => point.mutate({ path: 'check-in', body: { remote: true } })}>{t('Je suis en télétravail')}</button>
              )}
              {appClock !== 'tous' && <p className="text-sm text-muted">{t('Au bureau, pointez avec la pointeuse.')}</p>}
            </>
          )}
          {today?.checkIn && !today.checkOut && (appClock === 'tous' || today.status === 'teletravail') && (
            <button type="button" className="btn-primary w-full" disabled={point.isPending}
              onClick={() => point.mutate({ path: 'check-out' })}>{t('Pointer mon départ')}</button>
          )}
        </div>
      )}</Loaded>
    </section>
  );
}
