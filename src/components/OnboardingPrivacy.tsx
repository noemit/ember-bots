import type { MouseEvent } from 'react';

const openExternal = (event: MouseEvent<HTMLAnchorElement>) => {
  event.preventDefault();
  void window.ember.openExternal(event.currentTarget.href);
};

/** A human ending to setup; the provider caveat stays beside the privacy promise. */
export default function OnboardingPrivacy() {
  const linkClass = 'rounded-sm underline decoration-current/40 underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring';
  return (
    <section aria-labelledby="onboarding-privacy-title" className="mx-auto flex min-h-full max-w-3xl flex-col justify-center gap-5 py-3">
      <div className="space-y-3">
        <p className="text-sm font-medium uppercase tracking-[.18em] text-muted-foreground">Yours to use</p>
        <h3 id="onboarding-privacy-title" className="text-3xl font-semibold leading-[1.12] tracking-tight sm:text-4xl lg:text-5xl">
          Free, open source, and private.
        </h3>
        <p className="max-w-xl text-lg leading-relaxed sm:text-xl">
          Ember doesn’t send us analytics, crash reports, or bug reports. That means we won’t know when something breaks unless you tell us.
        </p>
      </div>
      <p className="max-w-xl text-base leading-relaxed text-muted-foreground">
        Your conversations are stored on the computer running Kiln. Ember keeps settings, activity summaries and
        model-usage statistics on the computer running Ember. These local records aren’t sent to us.
      </p>
      <p className="max-w-xl text-base leading-relaxed text-muted-foreground">
        Your chosen AI provider receives the messages you send to it and the context your bots use, under that provider’s privacy policy. Ember requests model catalogues over the network. It only checks GitHub for Ember updates when you ask or turn on automatic checks. Other than that, we track nothing.
      </p>
      <div className="flex flex-wrap gap-x-6 gap-y-2 border-t border-border/60 pt-4 text-base">
        <p>Built by <a href="https://x.com/em_tbh" onClick={openExternal} className={linkClass}>Em</a></p>
        <p>Found an issue? <a href="mailto:mail@emtbh.com" onClick={openExternal} className={linkClass}>mail@emtbh.com</a></p>
      </div>
    </section>
  );
}
