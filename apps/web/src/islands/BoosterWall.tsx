import { useEffect, useState } from 'preact/hooks';
import { BoostersResponseSchema, type BoostersResponse } from '@barudak-waluh/shared';
import { createTranslator, type Locale } from '../i18n';

export interface BoosterWallProps {
  locale: Locale;
  inviteUrl?: string;
}

/**
 * Booster wall and perks (TB-026 / BW-30): perks from config, server boost count, and the
 * opt-in wall of boosters. Renders nothing when the API is unavailable so no empty shell shows.
 */
export default function BoosterWall({ locale, inviteUrl }: BoosterWallProps) {
  const t = createTranslator(locale);
  const [data, setData] = useState<BoostersResponse | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const res = await fetch('/api/boosters', {
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        });
        if (!res.ok) {
          return;
        }
        const parsed = BoostersResponseSchema.safeParse(await res.json());
        if (parsed.success) {
          setData(parsed.data);
        }
      } catch {
        // Unavailable or aborted: keep the section hidden.
      }
    })();
    return () => controller.abort();
  }, []);

  if (!data) {
    return null;
  }
  const hasContent = data.perks.length > 0 || data.boosters.length > 0 || data.boostCount !== null;
  if (!hasContent) {
    return null;
  }

  return (
    <section id="booster" class="booster-section" aria-labelledby="booster-heading">
      <div class="container">
        <div class="card booster-panel">
          <div class="booster-head">
            <div class="booster-head-copy">
              <div class="booster-title-row">
                <h2 id="booster-heading" class="booster-heading">
                  {t('booster.heading')}
                </h2>
                {data.boostCount !== null ? (
                  <span class="booster-count-pill">
                    {t('booster.count', { count: String(data.boostCount) })}
                  </span>
                ) : null}
              </div>
              <p class="booster-intro">{t('booster.intro')}</p>
            </div>
            {inviteUrl ? (
              <a
                class="btn btn-secondary booster-cta"
                href={inviteUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                {t('booster.cta')}
              </a>
            ) : null}
          </div>

          <div class="booster-wall-block">
            <h3 class="booster-subheading">{t('booster.wallHeading')}</h3>
            {data.boosters.length > 0 ? (
              <ul class="booster-wall">
                {data.boosters.map((booster) => (
                  <li key={booster.userId} class="booster-chip">
                    {booster.avatarUrl ? (
                      <img
                        class="booster-avatar"
                        src={booster.avatarUrl}
                        alt=""
                        width="32"
                        height="32"
                        loading="lazy"
                        decoding="async"
                      />
                    ) : (
                      <span class="booster-avatar booster-avatar--fallback" aria-hidden="true">
                        {booster.displayName.slice(0, 1).toUpperCase()}
                      </span>
                    )}
                    <span class="booster-name">{booster.displayName}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p class="booster-empty">{t('booster.empty')}</p>
            )}
          </div>

          {data.perks.length > 0 ? (
            <div class="booster-perks-block">
              <h3 class="booster-subheading">{t('booster.perksHeading')}</h3>
              <ul class="booster-perks">
                {data.perks.map((perk) => (
                  <li key={perk.en} class="booster-perk">
                    {perk[locale]}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <p class="booster-optin-note">{t('booster.optInNote')}</p>
        </div>
      </div>
    </section>
  );
}
