import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { api, type DayKind, type DetectedOvertime, type Employee, type Overtime as Item } from '../api';
import { useAuth } from '../auth';
import { duration, leaveStatuses, monthName, shiftMonth, today, weekDate } from '../format';
import { t } from '../i18n';
import { ask } from './Confirmation';
import Icon from './Icon';
import { Alert, Avatar, Badge, Empty, Loaded, Panel, type Tone } from './ui';

const tone: Record<Item['status'], Tone> = { en_attente: 'warn', approuve: 'good', refuse: 'bad', annule: 'neutral' };
const kinds: Record<DayKind, string> = { semaine: t('En semaine'), weekend: t('Week-end'), ferie: t('Jour férié') };

type Draft = { employeeId: string; day: string; minutes: number };

function OvertimeForm({ lead, draft, onClose }: { lead: boolean; draft: Draft | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const me = useAuth().user!.id;
  const people = useQuery({ queryKey: ['employees', '', '', 'actifs'], queryFn: () => api<Employee[]>('/employees'), enabled: lead });
  const [employeeId, setEmployeeId] = useState(draft && draft.employeeId !== me ? draft.employeeId : '');
  const create = useMutation({
    mutationFn: (body: object) => api('/overtime', body),
    onSuccess: () => { void queryClient.invalidateQueries({ queryKey: ['overtime'] }); onClose(); },
  });
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const minutes = Number(data.get('hours')) * 60 + Number(data.get('mins'));
    create.mutate({ employeeId, day: data.get('day'), minutes, reason: data.get('reason') });
  };
  const initial = draft?.minutes ?? 60;
  return (
    <Panel title={t('Déclarer des heures supplémentaires')} onClose={onClose}>
      <form className="space-y-4" onSubmit={submit}>
        <Alert>{create.error?.message}</Alert>
        {lead && (
          <label className="block"><span className="label">{t('Personne')}</span>
            <select className="input" value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
              <option value="">{t('Moi-même')}</option>
              {people.data?.filter((p) => p.id !== me).map((p) => <option key={p.id} value={p.id}>{p.firstName} {p.lastName}</option>)}
            </select>
          </label>
        )}
        {employeeId && <p className="text-sm text-muted">{t('Saisies pour une personne de votre équipe, les heures sont acceptées directement.')}</p>}
        <label className="block"><span className="label">{t('Jour')}</span>
          <input className="input" name="day" type="date" required max={today()} defaultValue={draft?.day ?? today()} />
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="block"><span className="label">{t('Heures')}</span>
            <input className="input" name="hours" type="number" min="0" max="16" required defaultValue={Math.floor(initial / 60)} />
          </label>
          <label className="block"><span className="label">{t('Minutes')}</span>
            <select className="input" name="mins" defaultValue={String(Math.min(45, Math.round((initial % 60) / 15) * 15))}>
              {['0', '15', '30', '45'].map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </label>
        </div>
        <label className="block"><span className="label">{t('Motif (facultatif)')}</span>
          <textarea className="input py-2.5" name="reason" rows={2} maxLength={300} />
        </label>
        <button className="btn-primary w-full" disabled={create.isPending}>{employeeId ? t('Enregistrer') : t('Envoyer la demande')}</button>
      </form>
    </Panel>
  );
}

function OvertimeRow({ item: o, team }: { item: Item; team: boolean }) {
  const queryClient = useQueryClient();
  const [comment, setComment] = useState('');
  const act = useMutation({
    mutationFn: ({ path, body }: { path: string; body: object }) => api(`/overtime/${o.id}/${path}`, body),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['overtime'] }),
  });
  return (
    <li className="card space-y-3">
      <div className="flex items-start gap-3">
        {team && <Avatar name={o.employee} id={o.employeeId} />}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-extrabold">{team ? o.employee : duration(o.minutes)}</p>
            <Badge tone={tone[o.status]}>{leaveStatuses[o.status]}</Badge>
          </div>
          <p className="text-sm text-muted first-letter:uppercase">{weekDate(o.day)}{team && ` · ${duration(o.minutes)}`}</p>
          {o.reason && <p className="mt-2 text-sm break-words">{o.reason}</p>}
          {o.decidedBy && (
            <p className="mt-2 text-sm text-muted">{t('Traité par {name}', { name: o.decidedBy })}{o.decisionComment && ` : « ${o.decisionComment} »`}</p>
          )}
        </div>
      </div>
      <Alert>{act.error?.message}</Alert>
      {o.canDecide && (
        <input className="input" placeholder={t('Commentaire (facultatif)')} aria-label={t('Commentaire')} value={comment}
          maxLength={300} onChange={(e) => setComment(e.target.value)} />
      )}
      {(o.canDecide || o.canCancel) && (
        <div className="flex flex-wrap gap-2">
          {o.canDecide && (
            <>
              <button type="button" className="btn-danger flex-1" disabled={act.isPending}
                onClick={() => ask({ title: t('Refuser cette demande ?'), detail: `${`${o.employee} · ${weekDate(o.day)} · ${duration(o.minutes)}`} — ${t('La décision est définitive et ne pourra pas être modifiée.')}`, action: t('Refuser'), run: () => act.mutate({ path: 'decision', body: { decision: 'refuse', comment } }) })}><Icon name="close" className="size-4" />{t('Refuser')}</button>
              <button type="button" className="btn-primary flex-1" disabled={act.isPending}
                onClick={() => act.mutate({ path: 'decision', body: { decision: 'approuve', comment } })}><Icon name="check" className="size-4" />{t('Valider')}</button>
            </>
          )}
          {o.canCancel && (
            <button type="button" className="btn-ghost" disabled={act.isPending}
              onClick={() => (o.status === 'approuve'
                ? ask({ title: t('Annuler cet accord ?'), detail: t('La demande sera marquée comme annulée.'), action: t('Annuler l’accord'), run: () => act.mutate({ path: 'cancel', body: {} }) })
                : ask({ title: t('Annuler cette demande ?'), detail: t('Pour la reprendre, il faudra en créer une nouvelle.'), action: t('Annuler la demande'), run: () => act.mutate({ path: 'cancel', body: {} }) }))}>
              {o.status === 'approuve' ? t('Annuler l’accord') : t('Annuler la demande')}
            </button>
          )}
        </div>
      )}
    </li>
  );
}

const total = (list: Item[]) => list.filter((o) => o.status === 'approuve').reduce((sum, o) => sum + o.minutes, 0);

/** Heures supplémentaires du mois : les siennes, et pour un responsable celles de l'équipe et celles relevées par les présences. */
export default function Overtime() {
  const lead = useAuth().user!.role !== 'employe';
  const [month, setMonth] = useState(() => today().slice(0, 7));
  const [draft, setDraft] = useState<Draft | null | undefined>(undefined);
  const mine = useQuery({ queryKey: ['overtime', 'miennes', month], queryFn: () => api<{ approval: boolean; items: Item[] }>(`/overtime?scope=miennes&month=${month}`) });
  const team = useQuery({ queryKey: ['overtime', 'equipe', month], queryFn: () => api<{ approval: boolean; items: Item[] }>(`/overtime?scope=equipe&month=${month}`), enabled: lead });
  const detected = useQuery({ queryKey: ['overtime', 'detected', month], queryFn: () => api<DetectedOvertime[]>(`/overtime/detected?month=${month}`), enabled: lead });
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn-ghost !min-h-10 !px-2.5" aria-label={t('Mois précédent')} onClick={() => setMonth(shiftMonth(month, -1))}><Icon name="left" className="size-5 rtl:rotate-180" /></button>
        <h2 className="min-w-40 text-center text-lg font-extrabold first-letter:uppercase">{monthName(month)}</h2>
        <button type="button" className="btn-ghost !min-h-10 !px-2.5" aria-label={t('Mois suivant')} onClick={() => setMonth(shiftMonth(month, 1))}><Icon name="right" className="size-5 rtl:rotate-180" /></button>
        <button type="button" className="btn-primary ms-auto" onClick={() => setDraft(null)}><Icon name="plus" className="size-4" />{t('Déclarer des heures')}</button>
      </div>
      {mine.data && (
        <p className="rounded-2xl bg-soft px-4 py-3 text-sm text-muted">
          {mine.data.approval
            ? t('Seules les heures validées sont payées, avec la fiche de paie du mois.')
            : t('La paie compte encore les dépassements relevés par les présences. Pour ne payer que les heures validées, activez-le dans les paramètres de paie.')}
        </p>
      )}

      {lead && (
        <section className="space-y-3">
          <h3 className="text-lg font-extrabold">{t('Équipe')}</h3>
          <Loaded query={team}>{({ items }) => items.length === 0 ? <Empty>{t('Aucune heure déclarée ce mois-ci.')}</Empty> : (
            <>
              <p className="text-sm text-muted">{t('Validé ce mois-ci : {d}', { d: duration(total(items)) })}</p>
              <ul className="grid items-start gap-3 xl:grid-cols-2">{items.map((o) => <OvertimeRow key={o.id} item={o} team />)}</ul>
            </>
          )}</Loaded>
        </section>
      )}

      {lead && (
        <section className="space-y-3">
          <h3 className="text-lg font-extrabold">{t('Relevées par les présences')}</h3>
          <Loaded query={detected}>{(list) => list.length === 0 ? <Empty>{t('Aucun dépassement sans demande.')}</Empty> : (
            <ul className="card divide-y divide-line !py-1">
              {list.map((d) => (
                <li key={`${d.employeeId}-${d.day}`} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3">
                  <Avatar name={d.employee} id={d.employeeId} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-bold">{d.employee}</p>
                    <p className="truncate text-sm text-muted first-letter:uppercase">{weekDate(d.day)} · {kinds[d.kind]}</p>
                  </div>
                  <Badge tone="info">{duration(d.minutes)}</Badge>
                  <button type="button" className="btn-ghost" onClick={() => setDraft(d)}>{t('Déclarer')}</button>
                </li>
              ))}
            </ul>
          )}</Loaded>
        </section>
      )}

      <section className="space-y-3">
        {lead && <h3 className="text-lg font-extrabold">{t('Mes heures')}</h3>}
        <Loaded query={mine}>{({ items }) => items.length === 0 ? <Empty>{t('Aucune heure déclarée ce mois-ci.')}</Empty> : (
          <>
            <p className="text-sm text-muted">{t('Validé ce mois-ci : {d}', { d: duration(total(items)) })}</p>
            <ul className="grid items-start gap-3 xl:grid-cols-2">{items.map((o) => <OvertimeRow key={o.id} item={o} team={false} />)}</ul>
          </>
        )}</Loaded>
      </section>

      {draft !== undefined && <OvertimeForm lead={lead} draft={draft} onClose={() => setDraft(undefined)} />}
    </div>
  );
}
