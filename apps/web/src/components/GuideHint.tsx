import type { CredentialGuideInfo } from '@hypergate/shared';
import { useCopy } from '../lib/useCopy';

/** How to get a credential, shown in the add flow, beside Replace value, and when an agent asks for a key. */
export function GuideHint({ g }: { g: CredentialGuideInfo }) {
  const [, copy] = useCopy();
  return (
    <span className="row wrap-gap" style={{ gap: 8 }}>
      {g.createUrl && (
        <a className="btn sm" href={g.createUrl} target="_blank" rel="noreferrer">Get it ↗</a>
      )}
      {g.createCommand && (
        <button className="chip mono" title="Copy the command" onClick={() => copy(`guide-${g.service}`, g.createCommand!)}>
          $ {g.createCommand} ⧉
        </button>
      )}
    </span>
  );
}
