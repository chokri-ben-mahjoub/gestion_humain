import type { Employee } from '../api';
import { maritalStatuses, today } from '../format';
import { t } from '../i18n';

/** Informations personnelles, communes à la fiche RH et à « Mon compte ». */
export default function ProfileFields({ employee }: { employee: Employee | null }) {
  const text = (name: 'address' | 'emergencyName' | 'emergencyPhone' | 'nationalId' | 'socialSecurity', label: string, type = 'text') => (
    <label className="block"><span className="label">{label}</span>
      <input className="input" name={name} type={type} maxLength={300} defaultValue={employee?.[name] ?? ''} />
    </label>
  );
  return (
    <>
      <label className="block"><span className="label">{t('Date de naissance')}</span>
        <input className="input" name="birthDate" type="date" min="1930-01-01" max={today()} defaultValue={employee?.birthDate ?? ''} />
      </label>
      <label className="block"><span className="label">{t('Situation familiale')}</span>
        <select className="input" name="maritalStatus" defaultValue={employee?.maritalStatus ?? ''}>
          <option value="">{t('Non précisée')}</option>
          {Object.entries(maritalStatuses).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </label>
      <label className="block"><span className="label">{t('Nombre d’enfants')}</span>
        <input className="input" name="children" type="number" min={0} max={30} defaultValue={employee?.children ?? 0} />
      </label>
      {text('address', t('Adresse'))}
      {text('emergencyName', t('Contact d’urgence (nom)'))}
      {text('emergencyPhone', t('Contact d’urgence (téléphone)'), 'tel')}
    </>
  );
}
