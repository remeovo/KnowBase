import { Bell } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { wikiReviewSchedulesApi } from '@/lib/api';
import { useWikiActor } from '@/lib/use-wiki-actor';
import { wikiDueReviewsHref } from '@/lib/wiki-navigation';

export const wikiReviewScheduleChanged =
  'knowbase-wiki-review-schedule-changed';
const reminderInterval = 5 * 60 * 1000;

export function WikiReviewReminder() {
  const { key } = useWikiActor();
  return <Reminder key={key} />;
}

function Reminder() {
  const [due, setDue] = useState(false);
  useEffect(() => {
    let pending: AbortController | undefined;
    function refresh() {
      if (document.hidden) return;
      pending?.abort();
      const stop = new AbortController();
      pending = stop;
      wikiReviewSchedulesApi.reminder(stop.signal).then(
        (result) => {
          if (!stop.signal.aborted) setDue(result.due);
        },
        () => {
          if (!stop.signal.aborted) setDue(false);
        },
      );
    }
    refresh();
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener(wikiReviewScheduleChanged, refresh);
    const interval = window.setInterval(refresh, reminderInterval);
    return () => {
      pending?.abort();
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener(wikiReviewScheduleChanged, refresh);
      window.clearInterval(interval);
    };
  }, []);

  return due ? (
    <Link
      to={wikiDueReviewsHref}
      aria-label="有知识页已到复核日期"
      className="dashboard-icon-button rounded-full border border-primary/40 text-primary"
    >
      <Bell size={16} aria-hidden="true" />
    </Link>
  ) : null;
}
