import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Entry } from '../api';
import { attendanceStatuses } from '../format';
import { Alert, Loaded } from './ui';

export default function PointageCard() {
  const queryClient = useQueryClient();
  const me = useQuery({ queryKey: ['attendance', 'me'], queryFn: () => api<{ today: Entry | null }>('/attendance/me') });
  const point = useMutation({
    mutationFn: ({ path, body }: { path: string; body?: object }) => api(`/attendance/${path}`, body ?? {}),
    onSettled: () => queryClient.invalidateQueries(),
  });
  return (
    <section className="card">
      <h2 className="mb-3 text-lg font-extrabold">Mon pointage</h2>
      <Loaded query={me}>{({ today }) => (
        <div className="space-y-3">
          <Alert>{point.error?.message}</Alert>
          {today && (
            <p className="rounded-2xl bg-soft p-4">
              <span className="block text-sm font-bold text-muted">{attendanceStatuses[today.status!]}</span>
              <span className="font-display text-2xl font-extrabold">{today.checkIn ? <>{today.checkIn} <span className="text-muted">→</span> {today.checkOut ?? '…'}</> : 'Aucune heure'}</span>
            </p>
          )}
          {!today && (
            <>
              <button type="button" className="btn-primary w-full" disabled={point.isPending}
                onClick={() => point.mutate({ path: 'check-in' })}>Pointer mon arrivée</button>
              <button type="button" className="btn-ghost w-full" disabled={point.isPending}
                onClick={() => point.mutate({ path: 'check-in', body: { remote: true } })}>Je suis en télétravail</button>
            </>
          )}
          {today?.checkIn && !today.checkOut && (
            <button type="button" className="btn-primary w-full" disabled={point.isPending}
              onClick={() => point.mutate({ path: 'check-out' })}>Pointer mon départ</button>
          )}
        </div>
      )}</Loaded>
    </section>
  );
}
