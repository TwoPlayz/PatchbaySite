// What happens from the sign-in to the published mod, without any part of the page. The page shows
// `state` and calls the methods.

import { duration } from "./text.js";

export const LARGEST = 24 * 1024 * 1024;

const POLL = 3000;
const SLOWEST = 30_000;

/** The stages in which only the server has something to do. */
const WAITING = ["queued", "checking", "publishing"];
const RESULTS = ["passed", "needs_fix", "blocked", "failed", "waiting_for_review", "published"];

/** The four stations at the top of the page: sign in, file, check, publish. */
export function station(stage) {
  if (stage === "signed_out" || stage === "opening") return 0;
  if (stage === "choose" || stage === "sending") return 1;
  if (["passed", "publishing", "waiting_for_review", "published"].includes(stage)) return 3;
  return 2;
}

/** Uploads that the account may still take back. */
export const canForget = (status) => ["queued", "checking", "passed", "needs_fix", "blocked", "failed"].includes(status);

/** Why a file cannot be a mod, before anything is sent. `null` if it can. `start` is its first bytes. */
export function refuseFile({ name, size }, start) {
  if (!/\.patchbay$/i.test(name)) {
    return "This is no .patchbay file. The command `patchbay pack` makes one from your mod.";
  }
  if (size === 0) return "This file is empty.";
  if (size > LARGEST) return `This file has ${(size / 1024 / 1024).toFixed(1)} MiB. At most 24 MiB are possible.`;
  if (start && !(start[0] === 0x50 && start[1] === 0x4b)) {
    return "This file is damaged, or no mod was packed into it. Make it again with `patchbay pack`.";
  }
  return null;
}

/** How many uploads are left, in words. */
export function allowance(limits) {
  const left = Number(limits?.left);
  if (!Number.isInteger(left) || left < 0) return null;
  const again = Number(limits.resets_in) > 0 ? duration(Number(limits.resets_in)) : null;
  if (left > 0) return { isUsedUp: false, text: `You can check ${left} more ${left === 1 ? "file" : "files"} now.` };
  // Without a time, it is not about too many uploads.
  const text = again ? `You have used all your uploads for now. The next one is possible in ${again}.` : "This account cannot upload files at the moment.";
  return { isUsedUp: true, text };
}

export class Flow {
  #server;
  #changed;
  #later;
  #cancel = null;
  #failures = 0;
  /** Counts what the page turned to, so that late answers about something else are left alone. */
  #turn = 0;

  /** `later(run, milliseconds)` returns a function that cancels it. */
  constructor({ server, changed = () => {}, later }) {
    this.#server = server;
    this.#changed = changed;
    this.#later = later;
    this.state = {
      stage: server ? "opening" : "signed_out",
      me: null,
      uploads: [],
      /** The upload the page is about. */
      upload: null,
      /** 0 to 1 while a file is sent. */
      sent: 0,
      /** One sentence about what went wrong last. */
      problem: null,
      /** Something was asked and the answer is not here yet. */
      isBusy: false,
      isOffline: false,
    };
  }

  /** After the page was opened with a session: who is it, and is something still going on? */
  async open() {
    const turn = this.#begin({ stage: "opening", problem: null });
    try {
      const [me, uploads] = await Promise.all([this.#server.me(), this.#server.uploads()]);
      if (turn !== this.#turn) return;
      this.#set({ me, uploads });
      const newest = uploads[0];
      // Also one that has passed, because it waits for its author.
      if (newest && (WAITING.includes(newest.status) || newest.status === "passed")) await this.show(newest.id);
      else this.#set({ stage: "choose" });
    } catch (error) {
      if (turn === this.#turn) this.#fail(error, "opening");
    }
  }

  async send(file, proof) {
    const turn = this.#begin({ stage: "sending", sent: 0, problem: null, upload: null });
    const progress = (sent) => {
      if (turn === this.#turn && this.state.stage === "sending") this.#set({ sent: Math.min(1, sent) });
    };
    try {
      const upload = await this.#server.send(file, proof, progress);
      if (turn !== this.#turn) return;
      this.#take({ file_name: file.name, ...upload });
      this.#refresh();
    } catch (error) {
      if (turn !== this.#turn) return;
      this.#fail(error, "choose");
      this.#refresh();
    }
  }

  /** Turns to one of the earlier uploads. */
  async show(id) {
    const turn = this.#begin({ isBusy: true, problem: null });
    try {
      const upload = await this.#server.upload(id);
      if (turn === this.#turn) this.#take(upload);
    } catch (error) {
      if (turn !== this.#turn) return;
      if (error.status === 404) this.#fail(new Error("This upload is not there any more. Files are kept for a day at most."), "choose");
      else this.#fail(error, this.state.stage === "opening" ? "choose" : this.state.stage);
    }
  }

  /** The author has seen what players will see, and agrees. */
  async publish() {
    const { upload } = this.state;
    const turn = this.#begin({ isBusy: true, problem: null });
    try {
      const answer = await this.#server.publish(upload.id);
      if (turn === this.#turn) this.#take({ ...upload, message: undefined, ...answer });
    } catch (error) {
      if (turn === this.#turn) this.#fail(error, "passed");
    }
  }

  async forget(id) {
    const isShown = this.state.upload?.id === id;
    const turn = this.#begin({ isBusy: true, problem: null });
    try {
      await this.#server.forget(id);
      if (turn !== this.#turn) return;
      const uploads = this.state.uploads.filter((upload) => upload.id !== id);
      this.#set({ uploads, isBusy: false });
      if (isShown) this.#set({ stage: "choose", upload: null });
      else this.#watch();
      this.#refresh();
    } catch (error) {
      if (turn !== this.#turn) return;
      this.#fail(error, this.state.stage);
      this.#watch();
    }
  }

  /** Back to choosing a file. What is there already stays in the list. */
  restart() {
    this.#begin({ stage: "choose", upload: null, problem: null, isBusy: false });
    this.#refresh();
  }

  /** Forgets everything, also what is still on its way. */
  stop() {
    this.#begin({ stage: "signed_out", me: null, uploads: [], upload: null, problem: null, isBusy: false });
  }

  #begin(change) {
    this.#cancel?.();
    this.#cancel = null;
    this.#failures = 0;
    this.#set({ isOffline: false, ...change });
    return ++this.#turn;
  }

  #set(change) {
    this.state = { ...this.state, ...change };
    this.#changed(this.state);
  }

  /** Shows what the server says about the upload, and asks again if it is not done. */
  #take(upload) {
    const { status } = upload;
    const wasWaiting = WAITING.includes(this.state.stage);
    if (!WAITING.includes(status) && !RESULTS.includes(status)) {
      return this.#fail(new Error("The server says something that this page does not know. Reload the page."), "choose");
    }
    const uploads = this.state.uploads.some(({ id }) => id === upload.id)
      ? this.state.uploads.map((other) => (other.id === upload.id ? { ...other, status } : other))
      : this.state.uploads;
    this.#set({ stage: status, upload, uploads, isBusy: false, isOffline: false });
    if (wasWaiting && !WAITING.includes(status)) this.#refresh();
    this.#watch();
  }

  #watch(delay = POLL) {
    if (!WAITING.includes(this.state.stage)) return;
    this.#cancel?.();
    this.#cancel = this.#later(() => this.#ask(), delay);
  }

  async #ask() {
    const turn = this.#turn;
    try {
      const upload = await this.#server.upload(this.state.upload.id);
      if (turn !== this.#turn) return;
      this.#failures = 0;
      // Only what the server leaves out because it is known stays, such as the result.
      this.#take({ ...this.state.upload, message: undefined, ...upload });
    } catch (error) {
      if (turn !== this.#turn) return;
      if (error.status === 401) return this.#fail(error, "signed_out");
      if (error.status === 404) return this.#fail(new Error("This upload is not there any more. Files are kept for a day at most."), "choose");
      // The check goes on without this page, so there is nothing to give up.
      this.#failures++;
      if (this.#failures > 1) this.#set({ isOffline: true });
      this.#watch(Math.max((error.retryAfter ?? 0) * 1000, Math.min(SLOWEST, POLL * 2 ** this.#failures)));
    }
  }

  /** The account and the list, without disturbing anything if it fails. */
  async #refresh() {
    try {
      const [me, uploads] = await Promise.all([this.#server.me(), this.#server.uploads()]);
      if (this.state.stage !== "signed_out") this.#set({ me, uploads });
    } catch {
      // The old ones are good enough.
    }
  }

  #fail(error, stage) {
    const isOver = error.status === 401;
    if (isOver) this.#set({ me: null, uploads: [], upload: null });
    this.#set({ stage: isOver ? "signed_out" : stage, problem: error.message, isBusy: false });
  }
}
