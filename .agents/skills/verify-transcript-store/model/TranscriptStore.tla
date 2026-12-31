---- MODULE TranscriptStore ----
\* One user's cached copy of one root thread in `TranscriptStore` (crates/sprocket-transcript).
\* Each action is one step that the Rust code takes without an `.await` or a lock in between.
EXTENDS Naturals, FiniteSets

CONSTANTS N, Ticks, CanCrash

None == 0
Parts == 0..(N - 1)
Slots == 1..3
\* `TranscriptLease` values: reconcile_local_copy's `_lease`, download_parts' `_lease`, open_thread's.
Holders == {"rec", "recDl", "open"}
\* Tasks that take a slot `Arc` for one with_thread / with_thread_dir / remove_thread call.
\* `clean` is sprocket-host lib.rs `transcript_cleanup`: each tick runs local_copies::reconcile,
\* which reconciles every cached thread and only then applies local retention.
Procs == {"clean", "open", "run", "del"}
NoCopy == [has |-> FALSE, saved |-> 0, cloud |-> "present"]
FreshSlot == [state |-> "unloaded", index |-> {}, retLocked |-> FALSE]
EmptyDir == [exists |-> FALSE, parts |-> {}, copy |-> NoCopy, opened |-> "none"]

VARIABLES
    disk,         \* the thread directory: chunks, thread.json, last-opened
    cloud,        \* the thread's status in Convex
    entry,        \* `TranscriptStore.threads` entry for the directory (a Weak, maybe dead)
    slot,         \* `ThreadSlot` contents: SlotState, its index, and retention's IdleThread lock
    lease,
    arc,
    pc,
    ticks,
    rec,          \* reconcile_local_copy locals
    crashed,
    removedSlots, \* ghost: slots on which remove_thread committed
    resurrected   \* ghost: a call through a removed slot changed the directory

vars == <<disk, cloud, entry, slot, lease, arc, pc, ticks, rec, crashed, removedSlots, resurrected>>

Strong(s) == Cardinality({h \in Holders : lease[h] = s}) + Cardinality({p \in Procs : arc[p] = s})
Live(s) == Strong(s) > 0
LiveEntry == entry # None /\ Live(entry)
CanTakeSlot == LiveEntry \/ \E s \in Slots : ~Live(s)
\* store.rs thread_slot: the live entry, or a new slot that replaces a dead one.
Target == IF LiveEntry THEN entry ELSE CHOOSE s \in Slots : ~Live(s)
Install(s) ==
    IF LiveEntry
    THEN UNCHANGED <<slot, entry, removedSlots>>
    ELSE /\ slot' = [slot EXCEPT ![s] = FreshSlot]
         /\ entry' = s
         /\ removedSlots' = removedSlots \ {s}

Goto(p, next) == pc' = [pc EXCEPT ![p] = next]

TakeArc(p, next) ==
    /\ CanTakeSlot
    /\ arc' = [arc EXCEPT ![p] = Target]
    /\ Install(Target)
    /\ Goto(p, next)
    /\ UNCHANGED <<disk, cloud, lease, ticks, rec, crashed, resurrected>>

\* store.rs hold_thread
TakeLease(h, p, next) ==
    /\ CanTakeSlot
    /\ lease' = [lease EXCEPT ![h] = Target]
    /\ Install(Target)
    /\ Goto(p, next)
    /\ UNCHANGED <<disk, cloud, arc, ticks, rec, crashed, resurrected>>

DropLeases(hs, p, next) ==
    /\ lease' = [h \in Holders |-> IF h \in hs THEN None ELSE lease[h]]
    /\ arc' = [arc EXCEPT ![p] = None]
    /\ Goto(p, next)
    /\ UNCHANGED <<disk, cloud, entry, slot, ticks, rec, crashed, removedSlots, resurrected>>

\* A body runs once the slot's Mutex is free; the guard drops with the Arc when it returns.
S(p) == arc[p]
Ready(p) == arc[p] # None /\ ~slot[S(p)].retLocked
Removed(p) == slot[S(p)].state = "removed"
Loaded(s) == IF slot[s].state = "loaded" THEN slot[s].index ELSE disk.parts

\* with_thread succeeds: load_index creates the directory, then the operation adds `add`
\* to the chunks and the index and leaves the last-opened marker at `opened`.
ThreadOk(p, add, opened, next) ==
    LET s == S(p) IN
    /\ disk' = [disk EXCEPT !.exists = TRUE, !.parts = disk.parts \cup add, !.opened = opened]
    /\ slot' = [slot EXCEPT ![s].state = "loaded", ![s].index = Loaded(s) \cup add]
    /\ resurrected' = (resurrected \/ (s \in removedSlots /\ disk' # disk))
    /\ arc' = [arc EXCEPT ![p] = None]
    /\ Goto(p, next)
    /\ UNCHANGED <<cloud, entry, lease, ticks, crashed, removedSlots>>

\* with_thread or with_thread_dir on a Removed slot fails with REMOVED.
CallFails(p, next) ==
    /\ Removed(p)
    /\ arc' = [arc EXCEPT ![p] = None]
    /\ Goto(p, next)
    /\ UNCHANGED <<disk, cloud, entry, slot, lease, ticks, crashed, removedSlots, resurrected>>

\* store.rs remove_thread
RemoveBody(p, next) ==
    /\ Ready(p)
    /\ disk' = EmptyDir
    /\ slot' = [slot EXCEPT ![S(p)].state = "removed"]
    /\ removedSlots' = removedSlots \cup {S(p)}
    /\ arc' = [arc EXCEPT ![p] = None]
    /\ Goto(p, next)
    /\ UNCHANGED <<cloud, entry, lease, ticks, crashed, resurrected>>

\* local_copies.rs update_local_copy: with_thread_dir, skipped when the directory is gone.
UpdateCopy(p, copy, next) ==
    LET s == S(p) IN
    /\ IF disk.exists
       THEN /\ disk' = [disk EXCEPT !.copy = copy]
            /\ resurrected' = (resurrected \/ (s \in removedSlots /\ disk' # disk))
            /\ UNCHANGED slot
       ELSE /\ slot' = [slot EXCEPT ![s].state = "unloaded"]
            /\ UNCHANGED <<disk, resurrected>>
    /\ arc' = [arc EXCEPT ![p] = None]
    /\ Goto(p, next)
    /\ UNCHANGED <<cloud, entry, lease, ticks, crashed, removedSlots>>

----
\* sprocket-host local_copies.rs sync_statuses -> reconcile_local_copy, one pass per call.

RecQuery ==
    /\ pc["clean"] = "idle" /\ ticks < Ticks
    /\ ticks' = ticks + 1
    /\ Goto("clean", CASE cloud = "present" -> "lease"
                     [] cloud = "expired" -> "expRead"
                     [] cloud = "deleted" -> "rmArc")
    /\ UNCHANGED <<disk, cloud, entry, slot, lease, arc, rec, crashed, removedSlots, resurrected>>

RecLease == pc["clean"] = "lease" /\ TakeLease("rec", "clean", "readCopy")

\* `self.local_copy(..)` reads thread.json without the slot lock.
RecReadCopy ==
    /\ pc["clean"] = "readCopy"
    /\ LET saved == IF disk.copy.has THEN disk.copy.saved ELSE 0 IN
       /\ rec' = [rec EXCEPT !.saved = saved, !.next = N]
       /\ Goto("clean", IF saved < N THEN "dlLease" ELSE "updArc")
    /\ UNCHANGED <<disk, cloud, entry, slot, lease, arc, ticks, crashed, removedSlots, resurrected>>

\* download.rs download_parts; download_missing_page's own lease nests inside this one.
RecDlLease == pc["clean"] = "dlLease" /\ TakeLease("recDl", "clean", "mpArc")

RecMpArc == pc["clean"] = "mpArc" /\ TakeArc("clean", "mpBody")

\* missing_page; one page covers every part because TRANSCRIPT_CHUNK_SIZE > N.
RecMpBody ==
    /\ pc["clean"] = "mpBody" /\ Ready("clean")
    /\ \/ CallFails("clean", "fail") /\ UNCHANGED rec
       \/ /\ ~Removed("clean")
          /\ LET want == Parts \ Loaded(S("clean")) IN
             /\ ThreadOk("clean", {}, disk.opened, IF want = {} THEN "dlDone" ELSE "fetch")
             /\ rec' = [rec EXCEPT !.want = want]

\* `fetch(from, to)` reads Convex, which fails once the thread is expired or deleted.
RecFetch ==
    /\ pc["clean"] = "fetch"
    /\ Goto("clean", IF cloud = "present" THEN "apArc" ELSE "fail")
    /\ UNCHANGED <<disk, cloud, entry, slot, lease, arc, ticks, rec, crashed, removedSlots, resurrected>>

RecApArc == pc["clean"] = "apArc" /\ TakeArc("clean", "apBody")

\* append_parts, then download_missing_page's recheck and the next page.
RecApBody ==
    /\ pc["clean"] = "apBody" /\ Ready("clean")
    /\ \/ CallFails("clean", "fail")
       \/ ~Removed("clean") /\ ThreadOk("clean", rec.want, disk.opened, "mpArc")
    /\ UNCHANGED rec

RecDlDone == pc["clean"] = "dlDone" /\ DropLeases({"recDl"}, "clean", "rrArc")

RecRrArc == pc["clean"] = "rrArc" /\ TakeArc("clean", "rrBody")

\* read_parts_range(saved, total): the parts the index has.
RecRrBody ==
    /\ pc["clean"] = "rrBody" /\ Ready("clean")
    /\ \/ CallFails("clean", "fail") /\ UNCHANGED rec
       \/ /\ ~Removed("clean")
          /\ ThreadOk("clean", {}, disk.opened, "attach")
          /\ rec' = [rec EXCEPT !.seen = {q \in Loaded(S("clean")) : q >= rec.saved}]

\* cache_attachment for each part read: all cached leave saved_parts = total, and the first
\* failure sets saved_parts = part.number.
RecAttach ==
    /\ pc["clean"] = "attach"
    /\ \E next \in {N} \cup rec.seen : rec' = [rec EXCEPT !.next = next]
    /\ Goto("clean", "updArc")
    /\ UNCHANGED <<disk, cloud, entry, slot, lease, arc, ticks, crashed, removedSlots, resurrected>>

RecUpdArc == pc["clean"] = "updArc" /\ TakeArc("clean", "updBody")

RecUpdBody ==
    /\ pc["clean"] = "updBody" /\ Ready("clean")
    /\ \/ CallFails("clean", "fail")
       \/ ~Removed("clean") /\ UpdateCopy("clean", [has |-> TRUE, saved |-> rec.next, cloud |-> "present"], "drop")
    /\ UNCHANGED rec

RecDrop == pc["clean"] = "drop" /\ DropLeases({"rec"}, "clean", "retLock")

\* An error returns from reconcile_local_copy and drops every lease it held.
RecFail == pc["clean"] = "fail" /\ DropLeases({"rec", "recDl"}, "clean", "retLock")

\* CloudStatus::Expired: keep a root thread's copy, otherwise remove the thread.
RecExpRead ==
    /\ pc["clean"] = "expRead"
    /\ Goto("clean", IF disk.copy.has THEN "expArc" ELSE "rmArc")
    /\ UNCHANGED <<disk, cloud, entry, slot, lease, arc, ticks, rec, crashed, removedSlots, resurrected>>

RecExpArc == pc["clean"] = "expArc" /\ TakeArc("clean", "expBody")

\* The closure reads thread.json again and writes nothing when it is gone (`..copy?`).
RecExpBody ==
    /\ pc["clean"] = "expBody" /\ Ready("clean")
    /\ \/ CallFails("clean", "retLock")
       \/ /\ ~Removed("clean")
          /\ UpdateCopy("clean", IF disk.copy.has THEN [disk.copy EXCEPT !.cloud = "expired"] ELSE disk.copy, "retLock")
    /\ UNCHANGED rec

RecRmArc == pc["clean"] = "rmArc" /\ TakeArc("clean", "rmBody")
RecRmBody == pc["clean"] = "rmBody" /\ RemoveBody("clean", "retLock") /\ UNCHANGED rec

Reconcile ==
    \/ RecQuery \/ RecLease \/ RecReadCopy \/ RecDlLease \/ RecMpArc \/ RecMpBody \/ RecFetch
    \/ RecApArc \/ RecApBody \/ RecDlDone \/ RecRrArc \/ RecRrBody \/ RecAttach \/ RecUpdArc
    \/ RecUpdBody \/ RecDrop \/ RecFail \/ RecExpRead \/ RecExpArc \/ RecExpBody \/ RecRmArc
    \/ RecRmBody

----
\* store.rs open_thread (thread rows, transcript routes, the run's transcript watch): the lease
\* stays held while the thread is open.

OpenLease == pc["open"] = "idle" /\ TakeLease("open", "open", "moArc")
OpenMoArc == pc["open"] = "moArc" /\ TakeArc("open", "moBody")
OpenMoBody ==
    /\ pc["open"] = "moBody" /\ Ready("open")
    /\ \/ CallFails("open", "close")
       \/ ~Removed("open") /\ ThreadOk("open", {}, "fresh", "close")
    /\ UNCHANGED rec
OpenClose == pc["open"] = "close" /\ DropLeases({"open"}, "open", "done")

\* sprocket-agent output.rs RunOutput::record_parts: append_parts with no lease of its own.
RunArc == pc["run"] = "idle" /\ cloud = "present" /\ TakeArc("run", "apBody")
RunSkip ==
    /\ pc["run"] = "idle" /\ cloud # "present"
    /\ Goto("run", "done")
    /\ UNCHANGED <<disk, cloud, entry, slot, lease, arc, ticks, rec, crashed, removedSlots, resurrected>>
RunApBody ==
    /\ pc["run"] = "apBody" /\ Ready("run")
    /\ \/ CallFails("run", "done")
       \/ ~Removed("run") /\ ThreadOk("run", {N - 1}, disk.opened, "done")
    /\ UNCHANGED rec

\* sprocket-server routes/threads.rs delete_local_copy_handler: remove_thread.
DelArc == pc["del"] = "idle" /\ TakeArc("del", "rmBody")
DelRmBody == pc["del"] = "rmBody" /\ RemoveBody("del", "done") /\ UNCHANGED rec

\* sprocket-host local_copies.rs expire_local_copies -> retention.rs remove_threads_opened_before,
\* for a thread cached_thread_ids lists, after sync_statuses returns.
RetLockIdle ==
    /\ pc["clean"] = "retLock"
    /\ IF disk.exists /\ ~LiveEntry
       THEN LET s == CHOOSE t \in Slots : ~Live(t) IN
            /\ slot' = [slot EXCEPT ![s] = [FreshSlot EXCEPT !.retLocked = TRUE]]
            /\ entry' = s
            /\ removedSlots' = removedSlots \ {s}
            /\ arc' = [arc EXCEPT !["clean"] = s]
            /\ Goto("clean", "retBody")
       ELSE /\ Goto("clean", "idle")
            /\ UNCHANGED <<slot, entry, removedSlots, arc>>
    /\ UNCHANGED <<disk, cloud, lease, ticks, rec, crashed, resurrected>>

\* remove_if_opened_before, then the IdleThread guard drops.
RetBody ==
    /\ pc["clean"] = "retBody"
    /\ disk' = CASE ~disk.exists -> disk
                 [] disk.opened = "none" -> [disk EXCEPT !.opened = "fresh"]
                 [] disk.opened = "fresh" -> disk
                 [] disk.opened = "stale" -> EmptyDir
    /\ slot' = [slot EXCEPT ![S("clean")].retLocked = FALSE]
    /\ arc' = [arc EXCEPT !["clean"] = None]
    /\ Goto("clean", "idle")
    /\ UNCHANGED <<cloud, entry, lease, ticks, rec, crashed, removedSlots, resurrected>>

----
\* The world.

\* The last open falls behind the local retention cutoff.
Age ==
    /\ disk.exists /\ disk.opened = "fresh"
    /\ disk' = [disk EXCEPT !.opened = "stale"]
    /\ UNCHANGED <<cloud, entry, slot, lease, arc, pc, ticks, rec, crashed, removedSlots, resurrected>>

CloudExpires ==
    /\ cloud = "present" /\ cloud' = "expired"
    /\ UNCHANGED <<disk, entry, slot, lease, arc, pc, ticks, rec, crashed, removedSlots, resurrected>>

CloudDeletes ==
    /\ cloud = "present" /\ cloud' = "deleted"
    /\ UNCHANGED <<disk, entry, slot, lease, arc, pc, ticks, rec, crashed, removedSlots, resurrected>>

\* The machine loses power. atomic_write never syncs chunks or thread.json, so any of them can be
\* missing or damaged afterwards, and load_index discards damaged chunks. transcript_cleanup restarts.
Crash ==
    /\ CanCrash /\ ~crashed
    /\ crashed' = TRUE
    /\ \E kept \in SUBSET disk.parts, keepCopy \in BOOLEAN :
          disk' = [disk EXCEPT !.parts = kept, !.copy = IF keepCopy THEN @ ELSE NoCopy]
    /\ pc' = [p \in Procs |-> IF p = "clean" THEN "idle" ELSE "done"]
    /\ lease' = [h \in Holders |-> None]
    /\ arc' = [p \in Procs |-> None]
    /\ slot' = [s \in Slots |-> FreshSlot]
    /\ entry' = None
    /\ removedSlots' = {}
    /\ UNCHANGED <<cloud, ticks, rec, resurrected>>

Finished ==
    /\ pc["clean"] = "idle" /\ ticks = Ticks
    /\ \A p \in {"open", "run", "del"} : pc[p] = "done"
    /\ UNCHANGED vars

Next ==
    \/ Reconcile
    \/ OpenLease \/ OpenMoArc \/ OpenMoBody \/ OpenClose
    \/ RunArc \/ RunSkip \/ RunApBody
    \/ DelArc \/ DelRmBody
    \/ RetLockIdle \/ RetBody
    \/ Age \/ CloudExpires \/ CloudDeletes \/ Crash
    \/ Finished

Init ==
    /\ disk = EmptyDir
    /\ cloud = "present"
    /\ entry = None
    /\ slot = [s \in Slots |-> FreshSlot]
    /\ lease = [h \in Holders |-> None]
    /\ arc = [p \in Procs |-> None]
    /\ pc = [p \in Procs |-> "idle"]
    /\ ticks = 0
    /\ rec = [saved |-> 0, next |-> 0, want |-> {}, seen |-> {}]
    /\ crashed = FALSE
    /\ removedSlots = {}
    /\ resurrected = FALSE

Spec == Init /\ [][Next]_vars

----
\* Properties.

\* Every with_thread caller and retention exclude one another through a single slot.
SingleLiveSlot == Cardinality({s \in Slots : Live(s)}) <= 1

\* A loaded index lists exactly the parts on disk; append_parts trusts it to skip parts.
IndexTruthful == \A s \in Slots : (Live(s) /\ slot[s].state = "loaded") => slot[s].index = disk.parts

\* LocalCopy.saved_parts: "Parts 0..saved_parts are saved".
CopyTruthful == disk.copy.has => (0..(disk.copy.saved - 1)) \subseteq disk.parts

\* remove_thread: "fails later ones under leases held now", so a deleted copy stays deleted.
NoResurrection == ~resurrected
====
