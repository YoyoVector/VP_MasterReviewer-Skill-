export const defaultKeepAliveInterval = 20;
export const keepAliveIntervals = [4, 9, defaultKeepAliveInterval, 24];
export const keepAlivePrompt = '請稍等，我們正在檢查審查結果。這是 Reviewer Owl 的自動續留訊息。請只回覆「好，我等你。」不要使用工具、讀取檔案或繼續審查。';

export function createKeepAlive({ send, onChange, minuteMs = 60000, contactTimeoutMs = 90000 }) {
  let review;
  let plan;
  let pending;
  let lastContact;
  let status;

  function update(changes) {
    status = { ...status, ...changes };
    onChange();
  }

  function stop(reason = 'stopped') {
    if (plan) {
      clearTimeout(plan.timer);
      plan.controller.abort();
      plan = undefined;
      update({ stage: reason, nextAt: null });
    }
    return pending ?? Promise.resolve();
  }

  function schedule(current) {
    const nextAt = Date.now() + status.interval * minuteMs;
    const due = Math.min(nextAt, current.endsAt);
    update({ stage: 'waiting', nextAt: nextAt < current.endsAt ? nextAt : null });
    current.timer = setTimeout(() => {
      if (Date.now() >= current.endsAt) { void stop('finished'); return; }
      if (Date.now() - lastContact > contactTimeoutMs) { void stop('disconnected'); return; }
      current.timer = setTimeout(() => void stop('finished'), current.endsAt - Date.now()).unref();
      pending = pulse(current).finally(() => { pending = undefined; });
    }, Math.max(0, due - Date.now())).unref();
  }

  async function pulse(current) {
    update({ stage: 'sending', nextAt: null });
    try {
      const usage = await send(review, current.controller.signal);
      if (plan !== current) return;
      clearTimeout(current.timer);
      update({ sent: status.sent + 1, usage });
      if (usage?.input > 0 && usage.cached === 0) void stop('cache-miss');
      else if (Date.now() >= current.endsAt) void stop('finished');
      else schedule(current);
    } catch {
      if (plan === current) void stop('failed');
    }
  }

  function start(interval) {
    if (!review || pending || plan || !keepAliveIntervals.includes(interval)) return;
    lastContact = Date.now();
    plan = { controller: new AbortController(), endsAt: lastContact + 30 * minuteMs };
    status = { stage: 'off', interval, sent: 0, endsAt: plan.endsAt };
    schedule(plan);
  }

  return {
    get status() { return status; },
    contact() { lastContact = Date.now(); },
    attach(job, interval, enabled) {
      review = job;
      status = { stage: 'off', interval, sent: 0 };
      if (enabled) start(interval);
    },
    clear() {
      const stopped = stop();
      review = undefined;
      status = undefined;
      return stopped;
    },
    start,
    stop,
  };
}
