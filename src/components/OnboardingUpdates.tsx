import type { EmberSettings } from '../types';

type Consent = NonNullable<EmberSettings['updateCheckConsent']>;

export default function OnboardingUpdates({ consent, onChoose }: { consent?: Consent; onChoose: (choice: Consent) => void }) {
  return <fieldset aria-describedby="update-check-explanation" className="max-w-xl space-y-5">
    <legend className="text-2xl font-semibold">Check for Ember updates?</legend>
    <p id="update-check-explanation" className="leading-relaxed text-muted-foreground">
      Ember can check GitHub once a day while the app is open and let you know when an update is available.
      It won’t download or install an update unless you choose.
    </p>
    <div className="flex flex-wrap gap-3">
      {([['declined', 'Keep checks off'], ['allowed', 'Check automatically']] as const).map(([value, label]) => (
        <label key={value} className="flex cursor-pointer items-center gap-2 rounded-md border bg-background px-4 py-3 font-medium has-checked:border-highlight">
          <input type="radio" className="accent-highlight" name="update-check-consent" value={value} checked={consent === value} onChange={() => onChoose(value)} />
          {label}
        </label>
      ))}
    </div>
    <p className="leading-relaxed text-muted-foreground">
      You can skip this step. Automatic checks stay off unless you turn them on. Change your choice or check manually in Settings → Machines/Containers.
    </p>
  </fieldset>;
}
