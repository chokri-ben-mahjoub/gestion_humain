import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useDeferredValue, useState } from 'react';
import { api, type Department, type Employee } from '../api';
import { useAuth } from '../auth';
import ContractTemplates from '../components/ContractTemplates';
import EmployeeForm from '../components/EmployeeForm';
import ExportButton from '../components/ExportButton';
import Icon from '../components/Icon';
import { Avatar, Badge, Empty, Loaded, PageTitle, Segmented } from '../components/ui';
import { contracts, fullDate, roles, today } from '../format';
import { t } from '../i18n';

export default function Employes() {
  const admin = useAuth().user!.role === 'admin_rh';
  const [search, setSearch] = useState('');
  const [department, setDepartment] = useState('');
  const [status, setStatus] = useState<'actifs' | 'sortis'>('actifs');
  const [edited, setEdited] = useState<Employee | null | undefined>(undefined);
  const [templates, setTemplates] = useState(false);
  const term = useDeferredValue(search);
  const departments = useQuery({ queryKey: ['departments'], queryFn: () => api<Department[]>('/departments') });
  const filters = new URLSearchParams({ search: term, department, status });
  const query = useQuery({
    queryKey: ['employees', term, department, status],
    queryFn: () => api<Employee[]>(`/employees?${filters}`),
    placeholderData: keepPreviousData,
  });

  return (
    <>
      <PageTitle title={admin ? t('Employés') : t('Mon équipe')} subtitle={query.data && t('{n} personne(s)', { n: query.data.length })}>
        <ExportButton path={`/employees/export?${filters}`} filename={`employes-${today()}.xlsx`} />
        {admin && <button type="button" className="btn-ghost" onClick={() => setTemplates(true)}><Icon name="document" className="size-4" />{t('Modèles de contrat')}</button>}
        {admin && <button type="button" className="btn-primary" onClick={() => setEdited(null)}><Icon name="plus" className="size-4" />{t('Ajouter un employé')}</button>}
      </PageTitle>
      <div className="mb-4 flex flex-col gap-2 sm:flex-row">
        <label className="relative flex-1">
          <span className="sr-only">{t('Rechercher')}</span>
          <Icon name="search" className="absolute top-3 start-3.5 size-5 text-muted" />
          <input className="input !ps-11" type="search" placeholder={t('Nom, e-mail, poste ou matricule')} value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
        <select className="input sm:!w-52" aria-label={t('Service')} value={department} onChange={(e) => setDepartment(e.target.value)}>
          <option value="">{t('Tous les services')}</option>
          {departments.data?.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
        {admin && <Segmented value={status} onChange={setStatus} options={[['actifs', t('Actifs')], ['sortis', t('Désactivés')]]} />}
      </div>
      <Loaded query={query}>{(list) => list.length === 0 ? <Empty>{t('Aucun employé ne correspond.')}</Empty> : (
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {list.map((e) => {
            const name = `${e.firstName} ${e.lastName}`;
            return (
              <li key={e.id} className="card flex flex-col">
                <div className="flex items-start gap-3">
                  <Avatar name={name} id={e.id} className="size-14" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-extrabold">{name}</p>
                    <p className="truncate text-sm text-muted">{e.jobTitle}</p>
                  </div>
                  {admin && <button type="button" className="btn-ghost !min-h-10 !px-2.5" aria-label={t('Modifier {name}', { name })} onClick={() => setEdited(e)}><Icon name="edit" className="size-4" /></button>}
                </div>
                <div className="mt-3 flex flex-wrap gap-1.5">
                  <Badge tone="good">{e.department ?? t('Sans service')}</Badge>
                  <Badge>{contracts[e.contract]}{e.contractEnd && ` ${t('→')} ${e.contractEnd.split('-').reverse().join('/')}`}</Badge>
                  {e.departureDate && <Badge tone="warn">{t('Départ : {date}', { date: fullDate(e.departureDate) })}</Badge>}
                  {e.role !== 'employe' && <Badge tone="info">{roles[e.role]}</Badge>}
                </div>
                <div className="mt-3 space-y-0.5 border-t border-line pt-3 text-sm">
                  <a className="block truncate font-semibold text-brand-strong hover:underline" href={`mailto:${e.email}`}>{e.email}</a>
                  <p className="text-muted">{e.phone ? <a dir="ltr" href={`tel:${e.phone}`}>{e.phone}</a> : t('Pas de téléphone')}</p>
                  <p className="text-muted"><bdi>{e.matricule}</bdi>{e.manager && ` · ${t('Resp. {name}', { name: e.manager })}`}</p>
                </div>
              </li>
            );
          })}
        </ul>
      )}</Loaded>
      {templates && <ContractTemplates onClose={() => setTemplates(false)} />}
      {edited !== undefined && <EmployeeForm employee={edited} onClose={() => setEdited(undefined)} />}
    </>
  );
}
