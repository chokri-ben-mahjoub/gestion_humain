import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type Objective, type PersonReviews, type Review } from '../api';
import { fullDate, objectiveStatuses, ratings, reviewKinds, reviewStatuses, shortDate, today } from '../format';
import { t } from '../i18n';
import { ask } from './Confirmation';
import Icon from './Icon';
import { Alert, Badge, Empty, Loaded, Segmented, type Tone } from './ui';

export const reviewTone: Record<Review['status'], Tone> = { preparation: 'warn', partagee: 'info', terminee: 'good' };
const objectiveTone: Record<Objective['status'], Tone> = { en_cours: 'info', atteint: 'good', partiel: 'warn', non_atteint: 'bad' };

function useSend() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ path, body, method }: { path: string; body?: object; method?: string }) => api(`/reviews${path}`, body, method),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['reviews'] }),
  });
}

function Section({ title, text }: { title: string; text: string | null }) {
  if (!text) return null;
  return (
    <div>
      <h4 className="text-sm font-extrabold text-muted">{title}</h4>
      <p dir="auto" className="text-sm break-words whitespace-pre-wrap">{text}</p>
    </div>
  );
}

function Area({ name, label, value, rows = 3 }: { name: string; label: string; value: string | null; rows?: number }) {
  return (
    <label className="block"><span className="label">{label}</span>
      <textarea dir="auto" className="input py-2.5" name={name} rows={rows} maxLength={3000} defaultValue={value ?? ''} />
    </label>
  );
}

/** Partie de l'évaluateur : enregistrée autant de fois que voulu, puis partagée. */
function ReviewerForm({ review: r }: { review: Review }) {
  const send = useSend();
  return (
    <form className="space-y-4" onSubmit={(e) => {
      e.preventDefault();
      const share = (e.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'partager';
      send.mutate({ path: `/${r.id}`, body: { ...Object.fromEntries(new FormData(e.currentTarget)), share }, method: 'PUT' });
    }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block"><span className="label">{t('Date de l’entretien')}</span>
          <input className="input" name="day" type="date" required defaultValue={r.day} />
        </label>
        <label className="block"><span className="label">{t('Appréciation')}</span>
          <select className="input" name="rating" defaultValue={r.rating ?? 0}>
            <option value={0}>{t('À choisir')}</option>
            {Object.entries(ratings).map(([key, label]) => <option key={key} value={key}>{key} · {label}</option>)}
          </select>
        </label>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Area name="strengths" label={t('Points forts')} value={r.strengths} />
        <Area name="improvements" label={t('Points à améliorer')} value={r.improvements} />
      </div>
      <Area name="summary" label={t('Avis général')} value={r.summary} />
      <Alert>{send.error?.message}</Alert>
      {send.isSuccess && <Alert tone="good">{t('Enregistré.')}</Alert>}
      <p className="text-sm text-muted">{t('La personne ne voit votre partie qu’après le partage.')}</p>
      <div className="flex flex-wrap gap-2">
        <button className="btn-ghost flex-1" disabled={send.isPending}>{t('Enregistrer')}</button>
        <button className="btn-primary flex-1" value="partager" disabled={send.isPending}>{t('Partager')}</button>
        <button type="button" className="btn-danger" disabled={send.isPending}
          onClick={() => ask({ title: t('Supprimer cette évaluation ?'), detail: t('Tout ce qui a été saisi sera perdu, y compris l’auto-évaluation.'), action: t('Supprimer'), run: () => send.mutate({ path: `/${r.id}`, method: 'DELETE' }) })}>
          {t('Supprimer')}
        </button>
      </div>
    </form>
  );
}

function ReviewCard({ review: r, canReview }: { review: Review; canReview: boolean }) {
  const send = useSend();
  const preparing = r.status === 'preparation';
  return (
    <li className="space-y-4 rounded-3xl border border-line bg-surface p-4 sm:p-5">
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-extrabold">{reviewKinds[r.kind]}</p>
          <Badge tone={reviewTone[r.status]}>{reviewStatuses[r.status]}</Badge>
        </div>
        <p className="text-sm text-muted">{fullDate(r.day)}{r.reviewer && ` · ${t('Avec {name}', { name: r.reviewer })}`}</p>
      </div>
      {!preparing && r.rating && <p className="rounded-2xl bg-soft px-4 py-3 text-sm font-bold">{t('Appréciation')} : {r.rating}/5 · {ratings[r.rating]}</p>}
      {!canReview && preparing ? (
        <form className="space-y-3" onSubmit={(e) => {
          e.preventDefault();
          send.mutate({ path: `/${r.id}/self`, body: Object.fromEntries(new FormData(e.currentTarget)), method: 'PUT' });
        }}>
          <Area name="text" label={t('Mon auto-évaluation')} value={r.selfReview} rows={5} />
          <p className="text-sm text-muted">{t('Vos réussites, vos difficultés et vos souhaits. Visible par votre évaluateur et les RH dès l’enregistrement.')}</p>
          <Alert>{send.error?.message}</Alert>
          {send.isSuccess && <Alert tone="good">{t('Enregistré.')}</Alert>}
          <button className="btn-primary" disabled={send.isPending}>{t('Enregistrer')}</button>
        </form>
      ) : <Section title={t('Auto-évaluation')} text={r.selfReview} />}
      {canReview && preparing ? <ReviewerForm review={r} /> : (
        <>
          <Section title={t('Points forts')} text={r.strengths} />
          <Section title={t('Points à améliorer')} text={r.improvements} />
          <Section title={t('Avis général')} text={r.summary} />
        </>
      )}
      <Section title={t('Commentaire de la personne')} text={r.employeeComment} />
      {r.completedOn && <p className="text-sm text-muted">{t('Lue et confirmée le {date}', { date: fullDate(r.completedOn) })}</p>}
      {r.status === 'partagee' && (canReview ? (
        <div className="space-y-2">
          <p className="text-sm text-muted">{t('En attente de la confirmation de la personne.')}</p>
          <Alert>{send.error?.message}</Alert>
          <button type="button" className="btn-ghost" disabled={send.isPending} onClick={() => send.mutate({ path: `/${r.id}/reopen`, body: {} })}>{t('Reprendre la rédaction')}</button>
        </div>
      ) : (
        <form className="space-y-3" onSubmit={(e) => {
          e.preventDefault();
          send.mutate({ path: `/${r.id}/acknowledge`, body: Object.fromEntries(new FormData(e.currentTarget)) });
        }}>
          <Area name="comment" label={t('Commentaire (facultatif)')} value={null} />
          <Alert>{send.error?.message}</Alert>
          <button className="btn-primary" disabled={send.isPending}><Icon name="check" className="size-4" />{t('J’ai lu cette évaluation')}</button>
          <p className="text-sm text-muted">{t('Confirmer la lecture ne veut pas dire que vous êtes d’accord. L’évaluation devient définitive.')}</p>
        </form>
      ))}
    </li>
  );
}

function Objectives({ employeeId, list, canReview }: { employeeId: string; list: Objective[]; canReview: boolean }) {
  const send = useSend();
  return (
    <section className="space-y-3">
      <Alert>{send.error?.message}</Alert>
      {list.length === 0 ? <p className="text-sm text-muted">{t('Aucun objectif.')}</p> : (
        <ul className="divide-y divide-line">
          {list.map((o) => (
            <li key={o.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
              <span className="min-w-0 flex-1 basis-48 text-sm">
                <span dir="auto" className="block font-semibold break-words">{o.title}</span>
                {o.dueOn && <span className={`block ${o.status === 'en_cours' && o.dueOn < today() ? 'font-semibold text-red-700 dark:text-red-300' : 'text-muted'}`}>{t('Pour le {date}', { date: fullDate(o.dueOn) })}</span>}
              </span>
              {canReview ? (
                <span className="flex items-center gap-2">
                  <select className="input !min-h-10 !w-auto" aria-label={t('Statut de {name}', { name: o.title })} value={o.status} disabled={send.isPending}
                    onChange={(e) => send.mutate({ path: `/objectives/${o.id}`, body: { status: e.target.value }, method: 'PUT' })}>
                    {Object.entries(objectiveStatuses).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                  </select>
                  <button type="button" className="btn-ghost !min-h-10 !px-2.5" aria-label={t('Supprimer {name}', { name: o.title })} disabled={send.isPending}
                    onClick={() => ask({ title: t('Supprimer cet objectif ?'), detail: o.title, action: t('Supprimer'), run: () => send.mutate({ path: `/objectives/${o.id}`, method: 'DELETE' }) })}><Icon name="close" className="size-4" /></button>
                </span>
              ) : <Badge tone={objectiveTone[o.status]}>{objectiveStatuses[o.status]}</Badge>}
            </li>
          ))}
        </ul>
      )}
      {canReview && (
        <form className="grid gap-2 sm:grid-cols-[1fr_10rem_auto]" onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          send.mutate({ path: `/objectives/employee/${employeeId}`, body: Object.fromEntries(new FormData(form)) }, { onSuccess: () => form.reset() });
        }}>
          <input dir="auto" className="input" name="title" aria-label={t('Nouvel objectif')} placeholder={t('Nouvel objectif')} minLength={3} maxLength={300} required />
          <input className="input" name="dueOn" type="date" aria-label={t('Échéance (facultatif)')} title={t('Échéance (facultatif)')} />
          <button className="btn-ghost" disabled={send.isPending}><Icon name="plus" className="size-4" />{t('Ajouter')}</button>
        </form>
      )}
    </section>
  );
}

function NewReview({ employeeId }: { employeeId: string }) {
  const send = useSend();
  return (
    <form className="space-y-3 rounded-3xl bg-soft p-4" onSubmit={(e) => {
      e.preventDefault();
      send.mutate({ path: '', body: { ...Object.fromEntries(new FormData(e.currentTarget)), employeeId } });
    }}>
      <Alert>{send.error?.message}</Alert>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block"><span className="label">{t('Type')}</span>
          <select className="input" name="kind">
            {Object.entries(reviewKinds).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        <label className="block"><span className="label">{t('Date de l’entretien')}</span>
          <input className="input" name="day" type="date" required defaultValue={today()} />
        </label>
      </div>
      <p className="text-sm text-muted">{t('La personne est prévenue et peut écrire son auto-évaluation.')}</p>
      <button className="btn-primary w-full" disabled={send.isPending}><Icon name="plus" className="size-4" />{t('Ouvrir une évaluation')}</button>
    </form>
  );
}

/** Objectifs et évaluations d'une personne, pour elle-même ou pour qui l'évalue. */
export default function Reviews({ employeeId }: { employeeId: string }) {
  const [tab, setTab] = useState<'evaluations' | 'objectifs'>('evaluations');
  const query = useQuery({ queryKey: ['reviews', 'employee', employeeId], queryFn: () => api<PersonReviews>(`/reviews/employee/${employeeId}`) });
  return (
    <Loaded query={query}>{({ canReview, reviews, objectives }) => (
      <div className="space-y-4">
        <Segmented value={tab} onChange={setTab} options={[['evaluations', t('Évaluations')], ['objectifs', `${t('Objectifs')} (${objectives.length})`]]} />
        <div hidden={tab !== 'objectifs'}><Objectives employeeId={employeeId} list={objectives} canReview={canReview} /></div>
        <section className="space-y-3" hidden={tab !== 'evaluations'}>
          {canReview && reviews.every((r) => r.status === 'terminee') && <NewReview employeeId={employeeId} />}
          {reviews.length === 0 ? <Empty>{t('Aucune évaluation.')}</Empty>
            : <ul className="space-y-3">{reviews.map((r) => <ReviewCard key={r.id} review={r} canReview={canReview} />)}</ul>}
        </section>
      </div>
    )}</Loaded>
  );
}

/** Résumé de la dernière évaluation, pour la liste de l'équipe. */
export function lastReview(p: { kind: Review['kind'] | null; day: string | null; rating: number | null }): string {
  if (!p.kind || !p.day) return t('Jamais évalué');
  return `${reviewKinds[p.kind]} · ${shortDate(p.day)} ${p.day.slice(0, 4)}${p.rating ? ` · ${p.rating}/5` : ''}`;
}
