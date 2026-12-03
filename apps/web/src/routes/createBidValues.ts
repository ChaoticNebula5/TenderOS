// The create form's values as the API takes them (PR 50, decision 0146).
// Its own file so CreateBid.tsx exports only its component (fast refresh).

// A date alone is due at the end of that day in IST and reads "time not
// set"; a time is IST, so it is sent with its +05:30 offset. No date, no due.
export function dueValue(date: string, time: string): string | null {
  if (!date) return null;
  return time ? `${date}T${time}:00+05:30` : date;
}
