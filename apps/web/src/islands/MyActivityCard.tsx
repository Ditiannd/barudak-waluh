import { useEffect, useState } from 'preact/hooks';
import {
  IdeasListResponseSchema,
  LfgListResponseSchema,
  ShowcaseListResponseSchema,
  type IdeaItem,
  type IdeaStatus,
  type LfgPostItem,
  type ShowcaseItem,
} from '@barudak-waluh/shared';
import { createTranslator, type Locale, type MessageKey } from '../i18n';

export interface MyActivityCardProps {
  locale: Locale;
  userId: string;
}

const IDEA_STATUS_KEYS: Record<IdeaStatus, MessageKey> = {
  new: 'ideas.status.new',
  planned: 'ideas.status.planned',
  doing: 'ideas.status.doing',
  done: 'ideas.status.done',
  declined: 'ideas.status.declined',
};

/**
 * Full-width "Aktivitas saya" dashboard summary card:
 * Aggregates the signed-in member's own Mabar posts, Suggestions, and Showcase uploads
 * strictly from real API responses (no placeholders, `R15`).
 */
export default function MyActivityCard({ locale, userId }: MyActivityCardProps) {
  const t = createTranslator(locale);
  const [myLfg, setMyLfg] = useState<LfgPostItem[]>([]);
  const [myIdeas, setMyIdeas] = useState<IdeaItem[]>([]);
  const [myShowcase, setMyShowcase] = useState<ShowcaseItem[]>([]);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const init: RequestInit = {
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        };
        const [lfgRes, ideasRes, showcaseRes] = await Promise.all([
          fetch('/api/lfg', init),
          fetch('/api/ideas', init),
          fetch('/api/showcase', init),
        ]);
        if (lfgRes.ok) {
          const parsed = LfgListResponseSchema.safeParse(await lfgRes.json());
          if (parsed.success) {
            setMyLfg(parsed.data.posts.filter((p) => p.authorId === userId));
          }
        }
        if (ideasRes.ok) {
          const parsed = IdeasListResponseSchema.safeParse(await ideasRes.json());
          if (parsed.success) {
            setMyIdeas(parsed.data.ideas.filter((it) => it.authorId === userId));
          }
        }
        if (showcaseRes.ok) {
          const parsed = ShowcaseListResponseSchema.safeParse(await showcaseRes.json());
          if (parsed.success) {
            setMyShowcase(parsed.data.items.filter((it) => it.authorId === userId));
          }
        }
        setLoaded(true);
      } catch {
        // Ignore aborts or disabled community endpoints.
      }
    })();
    return () => controller.abort();
  }, [userId]);

  if (!loaded) {
    return null;
  }

  return (
    <section
      id="aktivitas-saya"
      class="dash-card dash-span-full"
      aria-label={t('dashboard.activity.heading')}
    >
      <div class="dash-card-header">
        <h2 class="dash-card-title">{t('dashboard.activity.heading')}</h2>
      </div>
      <p class="dash-muted">{t('dashboard.activity.intro')}</p>

      <div class="dash-activity-grid">
        <div class="dash-activity-col">
          <h3 class="dash-activity-sub">{t('dashboard.activity.mabarHeading')}</h3>
          {myLfg.length === 0 ? (
            <p class="dash-muted">{t('dashboard.activity.empty')}</p>
          ) : (
            <ul class="dash-activity-list">
              {myLfg.slice(0, 4).map((post) => (
                <li key={post.id} class="dash-activity-row">
                  <span class="dash-event-name">{post.game}</span>
                  <span class="dash-status-tag">
                    {t('mabar.slotsBadge', {
                      joined: String(post.joinedCount),
                      slots: String(post.slots),
                    })}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div class="dash-activity-col">
          <h3 class="dash-activity-sub">{t('dashboard.activity.ideasHeading')}</h3>
          {myIdeas.length === 0 ? (
            <p class="dash-muted">{t('dashboard.activity.empty')}</p>
          ) : (
            <ul class="dash-activity-list">
              {myIdeas.slice(0, 4).map((idea) => (
                <li key={idea.id} class="dash-activity-row">
                  <span class="dash-event-name">{idea.title}</span>
                  <span class="dash-role-tag">{t(IDEA_STATUS_KEYS[idea.status])}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div class="dash-activity-col">
          <h3 class="dash-activity-sub">{t('dashboard.activity.showcaseHeading')}</h3>
          {myShowcase.length === 0 ? (
            <p class="dash-muted">{t('dashboard.activity.empty')}</p>
          ) : (
            <ul class="dash-activity-list">
              {myShowcase.slice(0, 4).map((item) => (
                <li key={item.id} class="dash-activity-row">
                  <span class="dash-event-name">
                    {item.caption ||
                      (item.kind === 'image' ? t('showcase.kind.image') : t('showcase.kind.clip'))}
                  </span>
                  <span class={item.status === 'approved' ? 'dash-status-tag' : 'dash-role-tag'}>
                    {item.status === 'approved'
                      ? t('showcase.status.approved')
                      : t('showcase.status.pending')}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}
