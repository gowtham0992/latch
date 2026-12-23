// Plain words for a change to something in Mum's day other than her calendar and messages: contacts,
// medicines, bills, the front door, the shopping list. Used for both "was changed" and "was not
// changed", so the receipt never has to show her a web address.
//
// The name comes from the request the assistant made, and a stranger may have chosen it. So it is
// only repeated if it looks like a name: letters and hyphens, and short. Otherwise "one of your …".
const name = (id) => (/^[a-z][a-z-]{1,23}$/i.test(id) ? id.replace(/-+/g, ' ').trim() : null);
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const LISTS = {
  contacts: (n) => (n ? `${cap(n)}’s number in your contacts` : 'A number in your contacts'),
  medicines: (n) => (n ? `Your ${n} reminder` : 'One of your medicine reminders'),
  bills: (n) => (n ? `Your ${n} bill` : 'One of your bills'),
};

// { key, was, wasnt, about } or null if the request is about something else.
export function dayWords(method, path) {
  let m;
  if (method === 'PATCH' && (m = /^\/(contacts|medicines|bills)\/([\w-]{1,60})$/.exec(path ?? ''))) {
    const n = name(m[2]), what = LISTS[m[1]](n);
    return { key: `${m[1]}:${m[2]}`, about: n ?? m[1], was: `${what} was changed.`, wasnt: `${what} was not changed.` };
  }
  if (method === 'POST' && path === '/door/visitors') return { key: 'door', about: 'door', was: 'Someone was added to your front door list.', wasnt: 'Nobody was added to your front door list.' };
  if (method === 'POST' && path === '/shopping') return { key: 'shopping', about: 'shopping', was: 'Something was added to your shopping list.', wasnt: 'Nothing was added to your shopping list.' };
  return null;
}
