import { type Ride, rideKey, type Routine } from "../supabase/functions/_shared/routine.ts";
import type { Alert, Content, Favorite, Repo } from "../supabase/functions/_shared/types.ts";

export const T0 = Date.parse("2026-12-23T12:00:00+09:00"); // 수요일

export class MemoryRepo implements Repo {
  cache = new Map<string, unknown>();
  messages: [string, string, string][] = [];
  turns: Content[][] = [];
  favorites_ = new Map<string, Favorite>();
  list: Alert[] = [];
  nextId = 1;
  now = T0;
  async getCache<T>(key: string) { return (this.cache.get(key) ?? null) as T | null; }
  async setCache(key: string, value: unknown) { this.cache.set(key, value); }
  async addMessage(...message: [string, "user" | "bot", string]) { this.messages.push(message); }
  async addNote(user: string, question: string, reply?: string) { this.messages.push([user, "user", question]); if (reply) this.messages.push([user, "bot", reply]); }
  async countQuestions() { return this.messages.length; }
  async recentTurns() { return this.turns; }
  async addTurn(_: string, turn: Content[]) { this.turns.push(turn); }
  async favorite(user: string, route: string) { return this.favorites_.get(`${user}:${route}`) ?? null; }
  async favorites(user: string) { return [...this.favorites_].filter(([k]) => k.startsWith(user + ":")).map(([k, f]) => ({ route_no: k.split(":")[1], ...f })); }
  async saveFavorite(user: string, route: string, favorite: Favorite) { this.favorites_.set(`${user}:${route}`, favorite); }
  rides_ = new Map<string, { user: string; ride: Ride; uses: number }>();
  routines_: Routine[] = [];
  async useRide(user: string, ride: Ride) { const key = `${user}:${rideKey(ride)}`; this.rides_.set(key, { user, ride, uses: (this.rides_.get(key)?.uses ?? 0) + 1 }); }
  async rides(user: string, limit: number) { return [...this.rides_.values()].filter((r) => r.user === user).sort((a, b) => b.uses - a.uses).slice(0, limit).map((r) => r.ride); }
  async routines(user: string) { return structuredClone(this.routines_.filter((r) => r.user_id === user)); }
  async dueRoutines(until: number) { return structuredClone(this.routines_.filter((r) => Date.parse(r.next_at) <= until)); }
  async addRoutine(routine: Omit<Routine, "id">) { this.routines_.push({ ...structuredClone(routine), id: this.nextId++ }); }
  async removeRoutine(user: string, id: number) { const n = this.routines_.length; this.routines_ = this.routines_.filter((r) => r.user_id !== user || r.id !== id); return this.routines_.length < n; }
  async advanceRoutine(routine: Routine, next: number) {
    const row = this.routines_.find((r) => r.id === routine.id && r.next_at === routine.next_at);
    if (row) row.next_at = new Date(next).toISOString();
    return !!row;
  }
  async addAlert(alert: Omit<Alert, "id" | "created_at">) {
    this.list = this.list.filter((a) => !(a.user_id === alert.user_id && a.kind === alert.kind && a.target === alert.target));
    this.list.push({ ...structuredClone(alert), id: this.nextId++, created_at: new Date(this.now).toISOString() });
  }
  async alerts(user?: string) { return structuredClone(this.list.filter((a) => !user || a.user_id === user)); }
  async cancelAlerts(user: string, id?: number) {
    const before = this.list.length;
    this.list = this.list.filter((a) => a.user_id !== user || (id !== undefined && a.id !== id));
    return before - this.list.length;
  }
  async advanceAlert(alert: Alert, pending: number[], data: Alert["data"]) {
    const row = this.list.find((a) => a.id === alert.id && String(a.pending) === String(alert.pending));
    if (!row) return false;
    if (pending.length) Object.assign(row, { pending, data });
    else this.list = this.list.filter((a) => a !== row);
    return true;
  }
  async subscriptions() { return []; }
  async removeSubscription() {}
}
