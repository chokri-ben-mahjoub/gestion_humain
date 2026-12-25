import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, download, type Employee, type Expense } from '../api';
import { expenseCategories, fullDate, leaveStatuses, money, monthName, today } from '../format';
import { t } from '../i18n';
import { ask } from './Confirmation';
import Icon from './Icon';
import { Alert, Avatar, Badge, Empty, Loaded, Panel, type Tone } from './ui';

const MAX_SIZE = 2 * 1024 * 1024;
/** Assez grand pour lire un reçu, assez léger pour la base. */
const MAX_SIDE = 1600;
const tone: Record<Expense['status'], Tone> = { en_attente: 'warn', approuve: 'info', refuse: 'bad', annule: 'neutral' };

export function useExpenses(scope: 'miennes' | 'toutes', enabled = true) {
  return useQuery({ queryKey: ['payroll', 'expenses', scope], queryFn: () => api<Expense[]>(`/expenses?scope=${scope}`), enabled });
}

/** Une photo de téléphone dépasse souvent la limite : elle est réduite avant l'envoi. Un PDF part tel quel. */
async function prepare(file: File): Promise<{ name: string; content: Blob }> {
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
    if (file.size > MAX_SIZE) throw new Error(t('Fichier trop lourd : 2 Mo au maximum.'));
    return { name: file.name, content: file };
  }
  const image = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => {
    throw new Error(t('Image illisible. Choisissez une photo JPEG ou PNG.'));
  });
  const scale = Math.min(1, MAX_SIDE / Math.max(image.width, image.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(image.width * scale);
  canvas.height = Math.round(image.height * scale);
  const context = canvas.getContext('2d')!;
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close();
  const content = await new Promise<Blob | null>((resolve) => { canvas.toBlob(resolve, 'image/jpeg', 0.8); });
  if (!content) throw new Error(t('Image illisible. Choisissez une photo JPEG ou PNG.'));
  return { name: `${file.name.replace(/\.[^.]*$/, '').slice(0, 140) || 'recu'}.jpg`, content };
}

function ExpenseForm({ admin, onClose }: { admin: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const people = useQuery({ queryKey: ['employees', '', '', 'actifs'], queryFn: () => api<Employee[]>('/employees'), enabled: admin });
  const create = useMutation({
    mutationFn: async (form: FormData) => {
      const { receipt, ...expense } = Object.fromEntries(form);
      const { name, content } = await prepare(receipt as File);
      return api('/expenses', content, 'POST', {
        'X-Nom-Fichier': encodeURIComponent(name), 'X-Depense': encodeURIComponent(JSON.stringify(expense)),
      });
    },
    onSuccess: () => { void queryClient.invalidateQueries({ queryKey: ['payroll'] }); onClose(); },
  });
  return (
    <Panel title={t('Nouvelle note de frais')} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); create.mutate(new FormData(e.currentTarget)); }}>
        <Alert>{create.error?.message}</Alert>
        {admin && (
          <label className="block"><span className="label">{t('Personne')}</span>
            <select className="input" name="employeeId" required defaultValue="">
              <option value="" disabled>{t('Choisir une personne')}</option>
              {people.data?.map((p) => <option key={p.id} value={p.id}>{p.firstName} {p.lastName}</option>)}
            </select>
          </label>
        )}
        <label className="block"><span className="label">{t('Type')}</span>
          <select className="input" name="category">
            {Object.entries(expenseCategories).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="block"><span className="label">{t('Date')}</span>
            <input className="input" name="day" type="date" required defaultValue={today()} max={today()} />
          </label>
          <label className="block"><span className="label">{t('Montant')}</span>
            <input className="input" name="amount" type="number" min="0.001" step="0.001" inputMode="decimal" required />
          </label>
        </div>
        <label className="block"><span className="label">{t('Reçu (photo ou PDF)')}</span>
          <input className="input py-2" name="receipt" type="file" accept="image/*,.pdf" required />
        </label>
        <label className="block"><span className="label">{t('Motif (facultatif)')}</span>
          <textarea className="input py-2.5" name="note" rows={2} maxLength={300} />
        </label>
        <button className="btn-primary w-full" disabled={create.isPending}>{create.isPending ? t('Envoi…') : t('Envoyer la demande')}</button>
      </form>
    </Panel>
  );
}

function ExpenseCard({ expense: x, admin }: { expense: Expense; admin: boolean }) {
  const queryClient = useQueryClient();
  const [comment, setComment] = useState('');
  const act = useMutation({
    mutationFn: ({ path, body, method }: { path: string; body: object; method?: string }) => api(`/expenses/${x.id}/${path}`, body, method),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['payroll'] }),
  });
  const receipt = useMutation({ mutationFn: () => download(`/expenses/${x.id}/receipt`, x.receipt) });
  const paid = x.paidMonth !== null || x.paidOn !== null;
  const due = x.status === 'approuve' && !paid;
  return (
    <li className="card space-y-3">
      <div className="flex items-start gap-3">
        {admin && <Avatar name={x.employee} id={x.employeeId} />}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-extrabold">{admin ? x.employee : expenseCategories[x.category]}</p>
            <Badge tone={paid ? 'good' : tone[x.status]}>{paid ? t('Remboursé') : due ? t('À rembourser') : leaveStatuses[x.status]}</Badge>
          </div>
          <p className="text-sm text-muted">{admin && `${expenseCategories[x.category]} · `}{fullDate(x.day)} · <b className="text-ink">{money(x.amount)}</b></p>
          {x.note && <p className="mt-2 text-sm break-words">{x.note}</p>}
          {x.decidedBy && (
            <p className="mt-2 text-sm text-muted">{t('Traité par {name}', { name: x.decidedBy })}{x.decisionComment && ` : « ${x.decisionComment} »`}</p>
          )}
          {x.paidMonth && <p className="mt-2 text-sm text-muted">{t('Paie de {month}', { month: monthName(x.paidMonth) })}</p>}
          {x.paidOn && <p className="mt-2 text-sm text-muted">{t('Versement du {date}', { date: fullDate(x.paidOn) })}</p>}
        </div>
      </div>
      <Alert>{act.error?.message ?? receipt.error?.message}</Alert>
      {x.canDecide && (
        <input className="input" placeholder={t('Commentaire (facultatif)')} aria-label={t('Commentaire')} value={comment}
          maxLength={300} onChange={(e) => setComment(e.target.value)} />
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-ghost" disabled={receipt.isPending} onClick={() => receipt.mutate()}>{t('Télécharger le reçu')}</button>
        {x.canDecide && (
          <>
            <button type="button" className="btn-danger flex-1" disabled={act.isPending}
              onClick={() => ask({ title: t('Refuser cette demande ?'), detail: `${`${x.employee} · ${money(x.amount)}`} — ${t('La décision est définitive et ne pourra pas être modifiée.')}`, action: t('Refuser'), run: () => act.mutate({ path: 'decision', body: { decision: 'refuse', comment } }) })}><Icon name="close" className="size-4" />{t('Refuser')}</button>
            <button type="button" className="btn-primary flex-1" disabled={act.isPending}
              onClick={() => act.mutate({ path: 'decision', body: { decision: 'approuve', comment } })}><Icon name="check" className="size-4" />{t('Valider')}</button>
          </>
        )}
        {admin && due && (
          <>
            <button type="button" className="btn-ghost" disabled={act.isPending}
              onClick={() => act.mutate({ path: 'paid', body: { paid: true }, method: 'PUT' })}>{t('Remboursé hors paie')}</button>
            <button type="button" className="btn-danger" disabled={act.isPending}
              onClick={() => ask({ title: t('Annuler cet accord ?'), detail: t('La demande sera marquée comme annulée.'), action: t('Annuler l’accord'), run: () => act.mutate({ path: 'cancel', body: {} }) })}>
              {t('Annuler l’accord')}
            </button>
          </>
        )}
        {admin && x.paidOn && (
          <button type="button" className="btn-ghost" disabled={act.isPending}
            onClick={() => ask({ title: t('Annuler ce versement ?'), detail: t('La note de frais redeviendra à rembourser.'), action: t('Annuler le versement'), run: () => act.mutate({ path: 'paid', body: { paid: false }, method: 'PUT' }) })}>{t('Annuler le versement')}</button>
        )}
        {!admin && x.status === 'en_attente' && (
          <button type="button" className="btn-ghost" disabled={act.isPending}
            onClick={() => ask({ title: t('Annuler cette demande ?'), detail: t('Pour la reprendre, il faudra en créer une nouvelle.'), action: t('Annuler la demande'), run: () => act.mutate({ path: 'cancel', body: {} }) })}>{t('Annuler la demande')}</button>
        )}
      </div>
    </li>
  );
}

/** Notes de frais : toutes pour les RH, les siennes pour les autres. */
export default function Expenses({ admin }: { admin: boolean }) {
  const [creating, setCreating] = useState(false);
  const query = useExpenses(admin ? 'toutes' : 'miennes');
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-muted">{t('Les frais validés s’ajoutent à la prochaine fiche de paie, sans cotisation ni impôt.')}</p>
        <button type="button" className="btn-primary" onClick={() => setCreating(true)}><Icon name="plus" className="size-4" />{t('Nouvelle note de frais')}</button>
      </div>
      <Loaded query={query}>{(list) => list.length === 0 ? <Empty>{t('Aucune note de frais.')}</Empty> : (
        <ul className="grid items-start gap-3 xl:grid-cols-2">{list.map((x) => <ExpenseCard key={x.id} expense={x} admin={admin} />)}</ul>
      )}</Loaded>
      {creating && <ExpenseForm admin={admin} onClose={() => setCreating(false)} />}
    </>
  );
}
