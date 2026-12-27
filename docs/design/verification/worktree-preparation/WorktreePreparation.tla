---- MODULE WorktreePreparation ----
EXTENDS Naturals, TLC

CONSTANT AllowDeliverWhilePreparing, AllowCloseWhilePreparing,
         AllowRetryFromPreparing, AllowDeliverWhileClosed

VARIABLES
  prep, closed, deleted, queued, delivered, sent, retryFrom, running,
  deliveredAfterClose

vars == <<prep, closed, deleted, queued, delivered, sent, retryFrom, running,
          deliveredAfterClose>>

Init ==
  /\ prep = "none"
  /\ closed = FALSE
  /\ deleted = FALSE
  /\ queued = 0
  /\ delivered = 0
  /\ sent = 0
  /\ retryFrom = "none"
  /\ running = 0
  /\ deliveredAfterClose = FALSE

Start ==
  /\ prep = "none"
  /\ ~closed
  /\ ~deleted
  /\ prep' = "preparing"
  /\ retryFrom' = "none"
  /\ running' = running + 1
  /\ UNCHANGED <<closed, deleted, queued, delivered, sent, deliveredAfterClose>>

Send ==
  /\ ~closed
  /\ ~deleted
  /\ prep /= "none"
  /\ queued < 2
  /\ sent < 2
  /\ queued' = queued + 1
  /\ sent' = sent + 1
  /\ UNCHANGED <<prep, closed, deleted, delivered, retryFrom, running,
                 deliveredAfterClose>>

Complete ==
  /\ prep = "preparing"
  /\ running > 0
  /\ prep' = "ready"
  /\ running' = running - 1
  /\ UNCHANGED <<closed, deleted, queued, delivered, sent, retryFrom,
                 deliveredAfterClose>>

Fail ==
  /\ prep = "preparing"
  /\ running > 0
  /\ prep' = "failed"
  /\ running' = running - 1
  /\ UNCHANGED <<closed, deleted, queued, delivered, sent, retryFrom,
                 deliveredAfterClose>>

Retry ==
  /\ ~closed
  /\ ~deleted
  /\ (prep = "failed" \/ (AllowRetryFromPreparing /\ prep = "preparing"))
  /\ prep' = "preparing"
  /\ retryFrom' = prep
  /\ running' = running + 1
  /\ UNCHANGED <<closed, deleted, queued, delivered, sent, deliveredAfterClose>>

Close ==
  /\ ~closed
  /\ ~deleted
  /\ prep /= "none"
  /\ (prep /= "preparing" \/ AllowCloseWhilePreparing)
  /\ closed' = TRUE
  /\ UNCHANGED <<prep, deleted, queued, delivered, sent, retryFrom, running,
                 deliveredAfterClose>>

Delete ==
  /\ ~deleted
  /\ prep /= "none"
  /\ prep /= "preparing"
  /\ deleted' = TRUE
  /\ queued' = 0
  /\ UNCHANGED <<prep, closed, delivered, sent, retryFrom, running,
                 deliveredAfterClose>>

Deliver ==
  /\ ~deleted
  /\ queued > 0
  /\ ((prep = "ready" /\ ~closed)
      \/ (AllowDeliverWhilePreparing /\ prep = "preparing")
      \/ (AllowDeliverWhileClosed /\ closed /\ prep = "ready"))
  /\ queued' = queued - 1
  /\ delivered' = delivered + 1
  /\ deliveredAfterClose' = (deliveredAfterClose \/ closed)
  /\ UNCHANGED <<prep, closed, deleted, sent, retryFrom, running>>

Done ==
  UNCHANGED vars

Next ==
  Start \/ Send \/ Complete \/ Fail \/ Retry \/ Close \/ Delete \/ Deliver \/ Done

Spec ==
  Init /\ [][Next]_vars

NoDeliverBeforeReady ==
  delivered = 0 \/ prep = "ready"

NoDeliverAfterClose ==
  ~deliveredAfterClose

NoCloseWhilePreparing ==
  closed => prep /= "preparing"

SingleCreation ==
  running <= 1

RetryOnlyFromFailed ==
  retryFrom = "none" \/ retryFrom = "failed"

QueueNotLost ==
  deleted \/ queued + delivered = sent

====
