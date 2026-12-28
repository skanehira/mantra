---- MODULE MergeCleanup ----
EXTENDS Naturals, TLC

CONSTANT AllowRemoveAfterReply, AllowInputWithoutLock, AllowDeliverWithoutWorktree,
         AllowCleanupBeforeMerge

VARIABLES wt, stage, request, lock, checked, passes, delivered, closed,
          inputBeforeCleanup

vars == <<wt, stage, request, lock, checked, passes, delivered, closed,
          inputBeforeCleanup>>

Init ==
  /\ wt = "present"
  /\ stage = "none"
  /\ request = "none"
  /\ lock = "free"
  /\ checked = FALSE
  /\ passes = FALSE
  /\ delivered = FALSE
  /\ closed = FALSE
  /\ inputBeforeCleanup = FALSE

Merge ==
  /\ stage = "none"
  /\ ~closed
  /\ stage' = "done"
  /\ request' = "pending"
  /\ UNCHANGED <<wt, lock, checked, passes, delivered, closed,
                 inputBeforeCleanup>>

Input ==
  /\ stage = "done"
  /\ ~closed
  /\ (AllowInputWithoutLock \/ lock = "free")
  /\ stage' = "reply"
  /\ inputBeforeCleanup' = (request = "pending")
  /\ UNCHANGED <<wt, request, lock, checked, passes, delivered, closed>>

TakeCleanup ==
  /\ (request = "pending" \/ AllowCleanupBeforeMerge)
  /\ lock = "free"
  /\ ~closed
  /\ lock' = "cleanup"
  /\ UNCHANGED <<wt, stage, request, checked, passes, delivered, closed,
                 inputBeforeCleanup>>

CheckCleanup ==
  /\ lock = "cleanup"
  /\ ~checked
  /\ checked' = TRUE
  /\ passes' = ((stage = "done") \/ AllowRemoveAfterReply \/ AllowCleanupBeforeMerge)
  /\ UNCHANGED <<wt, stage, request, lock, delivered, closed,
                 inputBeforeCleanup>>

RemoveWorktree ==
  /\ lock = "cleanup"
  /\ checked
  /\ passes
  /\ wt = "present"
  /\ wt' = "removed"
  /\ request' = "handled"
  /\ lock' = "free"
  /\ checked' = FALSE
  /\ passes' = FALSE
  /\ UNCHANGED <<stage, delivered, closed, inputBeforeCleanup>>

SkipCleanup ==
  /\ lock = "cleanup"
  /\ checked
  /\ (~passes \/ wt = "removed")
  /\ request' = "handled"
  /\ lock' = "free"
  /\ checked' = FALSE
  /\ passes' = FALSE
  /\ UNCHANGED <<wt, stage, delivered, closed, inputBeforeCleanup>>

TakeRestore ==
  /\ stage = "reply"
  /\ wt = "removed"
  /\ ~closed
  /\ lock = "free"
  /\ lock' = "restore"
  /\ UNCHANGED <<wt, stage, request, checked, passes, delivered, closed,
                 inputBeforeCleanup>>

CreateWorktree ==
  /\ lock = "restore"
  /\ wt = "removed"
  /\ wt' = "present"
  /\ lock' = "free"
  /\ UNCHANGED <<stage, request, checked, passes, delivered, closed,
                 inputBeforeCleanup>>

Deliver ==
  /\ stage = "reply"
  /\ ~closed
  /\ ~delivered
  /\ (AllowDeliverWithoutWorktree \/ wt = "present")
  /\ delivered' = TRUE
  /\ UNCHANGED <<wt, stage, request, lock, checked, passes, closed,
                 inputBeforeCleanup>>

TakeClose ==
  /\ stage /= "none"
  /\ ~closed
  /\ lock = "free"
  /\ lock' = "close"
  /\ UNCHANGED <<wt, stage, request, checked, passes, delivered, closed,
                 inputBeforeCleanup>>

FinishClose ==
  /\ lock = "close"
  /\ closed' = TRUE
  /\ wt' = "removed"
  /\ request' = "handled"
  /\ lock' = "free"
  /\ checked' = FALSE
  /\ passes' = FALSE
  /\ UNCHANGED <<stage, delivered, inputBeforeCleanup>>

Crash ==
  /\ lock /= "free"
  /\ lock' = "free"
  /\ checked' = FALSE
  /\ passes' = FALSE
  /\ UNCHANGED <<wt, stage, request, delivered, closed, inputBeforeCleanup>>

Done ==
  /\ UNCHANGED vars

Next ==
  \/ Merge
  \/ Input
  \/ TakeCleanup
  \/ CheckCleanup
  \/ RemoveWorktree
  \/ SkipCleanup
  \/ TakeRestore
  \/ CreateWorktree
  \/ Deliver
  \/ TakeClose
  \/ FinishClose
  \/ Crash
  \/ Done

Spec == Init /\ [][Next]_vars

InputKeepsWorktree ==
  (inputBeforeCleanup /\ ~closed) => wt = "present"

DeliveredHasWorktree ==
  (delivered /\ ~closed) => wt = "present"

RemovedOnlyAfterMerge ==
  (wt = "removed" /\ ~closed) => stage /= "none"

====
