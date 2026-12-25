import { useEffect, useRef, useState } from 'react';
import { t } from '../i18n';
import Icon from './Icon';

interface Question {
  title: string;
  /** Ce que l'action change, ou à qui elle s'applique. */
  detail?: string;
  /** Texte du bouton qui confirme : le verbe de l'action. */
  action: string;
  /** Action à relire mais sans perte, comme valider une fiche. */
  safe?: boolean;
  run: () => void;
}

let show: ((question: Question) => void) | null = null;

/** Demande confirmation, puis lance `run`. À utiliser avant toute suppression ou action définitive. */
export function ask(question: Question): void {
  show?.(question);
}

/** Fenêtre unique, montée une fois à la racine ; elle passe au-dessus des autres fenêtres. */
export default function Confirmation() {
  const [question, setQuestion] = useState<Question | null>(null);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    show = setQuestion;
    return () => { show = null; };
  }, []);
  useEffect(() => { if (question && !ref.current?.open) ref.current?.showModal(); }, [question]);
  if (!question) return null;
  const { title, detail, action, safe, run } = question;
  // `close` rend le focus au bouton d'origine, puis `onClose` retire la fenêtre.
  const close = () => ref.current?.close();
  return (
    <dialog ref={ref} role="alertdialog" aria-labelledby="confirmation-titre" aria-describedby={detail && 'confirmation-detail'}
      onClose={() => setQuestion(null)} onClick={(e) => { if (e.target === e.currentTarget) close(); }}
      className="rise m-0 mt-auto w-full max-w-none rounded-t-3xl bg-surface text-ink backdrop:bg-black/50 sm:m-auto sm:max-w-md sm:rounded-3xl">
      <div className="p-6 text-center">
        <span className={`mx-auto grid size-14 place-items-center rounded-full ${safe ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-200' : 'bg-red-500/15 text-red-700 dark:text-red-300'}`}>
          <Icon name={safe ? 'check' : 'alert'} className="size-7" />
        </span>
        <h2 id="confirmation-titre" className="mt-4 text-xl font-extrabold break-words">{title}</h2>
        {detail && <p id="confirmation-detail" className="mt-2 break-words text-muted">{detail}</p>}
        <div className="mt-6 grid grid-cols-2 gap-3">
          {/* Premier bouton : il reçoit le focus, « Entrée » ne supprime donc rien. */}
          <button type="button" className="btn-ghost" onClick={close}>{t('Retour')}</button>
          <button type="button" className={safe ? 'btn-primary' : 'btn bg-red-700 text-white hover:bg-red-800'}
            onClick={() => { close(); run(); }}>{action}</button>
        </div>
      </div>
    </dialog>
  );
}
