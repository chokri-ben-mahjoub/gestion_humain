import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, download, type AdminRequest, type Employee } from '../api';
import { useAuth } from '../auth';
import { ask } from '../components/Confirmation';
import Icon from '../components/Icon';
import { Alert, Avatar, Badge, Empty, Loaded, Modal, PageTitle, Segmented, useStartView, type Tone } from '../components/ui';
import { fullDate, leaveStatuses, requestTypes } from '../format';
import { t } from '../i18n';

const tone: Record<AdminRequest['status'], Tone> = { en_attente: 'warn', approuve: 'good', refuse: 'bad', annule: 'neutral' };

function RequestForm({ admin, onClose }: { admin: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [type, setType] = useState<AdminRequest['type']>('attestation_travail');
  // Un certificat de travail concerne souvent une personne dont le compte est déjà désactivé.
  const people = useQuery({ queryKey: ['employees', 'tous'], queryFn: () => api<Employee[]>('/employees?status=tous'), enabled: admin });
  const create = useMutation({
    mutationFn: (body: object) => api('/requests', body),
    onSuccess: () => { void queryClient.invalidateQueries({ queryKey: ['requests'] }); onClose(); },
  });
  return (
    <Modal title={t('Nouvelle demande administrative')} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => {
        e.preventDefault();
        create.mutate(Object.fromEntries(new FormData(e.currentTarget)));
      }}>
        <Alert>{create.error?.message}</Alert>
        {admin && (
          <label className="block"><span className="label">{t('Personne')}</span>
            <select className="input" name="employeeId" required defaultValue="">
              <option value="" disabled>{t('Choisir une personne')}</option>
              {people.data?.map((p) => <option key={p.id} value={p.id}>{p.firstName} {p.lastName}</option>)}
            </select>
          </label>
        )}
        <label className="block"><span className="label">{t('Document')}</span>
          <select className="input" name="type" value={type} onChange={(e) => setType(e.target.value as AdminRequest['type'])}>
            {Object.entries(requestTypes).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        <label className="block"><span className="label">{type === 'autre' ? t('Votre demande') : t('Précisions pour les RH (facultatif)')}</span>
          <textarea className="input py-2.5" name="note" rows={3} maxLength={300} required={type === 'autre'} />
        </label>
        {type === 'certificat_travail' && <p className="text-sm text-muted">{t('Le certificat de travail se délivre après le départ de l’entreprise.')}</p>}
        <button className="btn-primary w-full" disabled={create.isPending}>{t('Envoyer la demande')}</button>
      </form>
    </Modal>
  );
}

function RequestCard({ request: r, admin }: { request: AdminRequest; admin: boolean }) {
  const queryClient = useQueryClient();
  const [comment, setComment] = useState('');
  const act = useMutation({
    mutationFn: ({ path, body }: { path: string; body: object }) => api(`/requests/${r.id}/${path}`, body),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['requests'] }),
  });
  const get = useMutation({ mutationFn: () => download(`/requests/${r.id}/pdf`, `${r.type.replace('_', '-')}-${r.reference}.pdf`) });
  const ready = r.status === 'approuve' && r.reference;
  return (
    <li className="card space-y-3">
      <div className="flex items-start gap-3">
        {admin && <Avatar name={r.employee} id={r.employeeId} />}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-extrabold">{admin ? r.employee : requestTypes[r.type]}</p>
            <Badge tone={tone[r.status]}>{leaveStatuses[r.status]}</Badge>
          </div>
          <p className="text-sm text-muted">{admin && `${requestTypes[r.type]} · `}{fullDate(r.createdOn)}{r.reference && <> · <bdi className="whitespace-nowrap">{r.reference}</bdi></>}</p>
          {r.note && <p className="mt-2 text-sm break-words">{r.note}</p>}
          {r.decidedBy && (
            <p className="mt-2 text-sm text-muted">{t('Traité par {name}', { name: r.decidedBy })}{r.decisionComment && ` : « ${r.decisionComment} »`}</p>
          )}
        </div>
      </div>
      <Alert>{act.error?.message ?? get.error?.message}</Alert>
      {admin && r.canDecide && (
        <div className="space-y-2">
          <input className="input" placeholder={r.type === 'autre' ? t('Votre réponse') : t('Commentaire (facultatif)')} aria-label={t('Commentaire')}
            value={comment} maxLength={300} onChange={(e) => setComment(e.target.value)} />
          <div className="grid grid-cols-2 gap-2">
            <button type="button" className="btn-danger" disabled={act.isPending}
              onClick={() => ask({ title: t('Refuser cette demande ?'), detail: `${`${r.employee} · ${requestTypes[r.type]}`} — ${t('La décision est définitive et ne pourra pas être modifiée.')}`, action: t('Refuser'), run: () => act.mutate({ path: 'decision', body: { decision: 'refuse', comment } }) })}><Icon name="close" className="size-4" />{t('Refuser')}</button>
            <button type="button" className="btn-primary" disabled={act.isPending}
              onClick={() => act.mutate({ path: 'decision', body: { decision: 'approuve', comment } })}><Icon name="check" className="size-4" />{r.type === 'autre' ? t('Accepter') : t('Établir le document')}</button>
          </div>
        </div>
      )}
      {(ready || (!admin && r.status === 'en_attente')) && (
        <div className="flex flex-wrap gap-2">
          {ready && <button type="button" className="btn-ghost" disabled={get.isPending} onClick={() => get.mutate()}>{t('Télécharger le PDF')}</button>}
          {ready && admin && (
            <button type="button" className="btn-danger" disabled={act.isPending}
              onClick={() => ask({ title: t('Annuler ce document ?'), detail: t('Le PDF ne pourra plus être téléchargé.'), action: t('Annuler le document'), run: () => act.mutate({ path: 'cancel', body: {} }) })}>
              {t('Annuler le document')}
            </button>
          )}
          {!admin && r.status === 'en_attente' && (
            <button type="button" className="btn-ghost" disabled={act.isPending}
              onClick={() => ask({ title: t('Annuler cette demande ?'), detail: t('Pour la reprendre, il faudra en créer une nouvelle.'), action: t('Annuler la demande'), run: () => act.mutate({ path: 'cancel', body: {} }) })}>{t('Annuler la demande')}</button>
          )}
        </div>
      )}
    </li>
  );
}

export default function Demandes() {
  const isAdmin = useAuth().user!.role === 'admin_rh';
  const [scope, setScope] = useState<'toutes' | 'miennes'>(useStartView(isAdmin ? ['toutes', 'miennes'] : ['miennes']));
  const [creating, setCreating] = useState(false);
  const admin = scope === 'toutes';
  const query = useQuery({ queryKey: ['requests', scope], queryFn: () => api<AdminRequest[]>(`/requests?scope=${scope}`) });
  return (
    <>
      <PageTitle title={t('Demandes administratives')} subtitle={t('Attestations, certificats et autres demandes aux RH')}>
        <button type="button" className="btn-primary" onClick={() => setCreating(true)}><Icon name="plus" className="size-4" />{t('Nouvelle demande')}</button>
      </PageTitle>
      {isAdmin && (
        <div className="mb-4">
          <Segmented value={scope} onChange={setScope} options={[['toutes', t('À traiter et historique')], ['miennes', t('Mes demandes')]]} />
        </div>
      )}
      <Loaded query={query}>{(list) => list.length === 0 ? <Empty>{t('Aucune demande.')}</Empty> : (
        <ul className="grid items-start gap-3 xl:grid-cols-2">{list.map((r) => <RequestCard key={r.id} request={r} admin={admin} />)}</ul>
      )}</Loaded>
      {creating && <RequestForm admin={admin} onClose={() => setCreating(false)} />}
    </>
  );
}
