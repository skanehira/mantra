---- MODULE SelfUpdate ----
EXTENDS Naturals, TLC

CONSTANT UseGate, CheckIdleAtLock, CheckStaged, TrackPending, CheckAtStart, MaxCommit, WorkKinds

Commits == 0..MaxCommit
NoCommit == 99
NoWork == "none"

VARIABLES
  mainCommit, runningCommit, distCommit, stagedCommit, prepareTarget, built,
  parent, server, runner, gate, activeKind, pendingWork

vars == <<mainCommit, runningCommit, distCommit, stagedCommit, prepareTarget,
          built, parent, server, runner, gate, activeKind, pendingWork>>

Init ==
  /\ mainCommit = 0
  /\ runningCommit = 0
  /\ distCommit = 0
  /\ stagedCommit = NoCommit
  /\ prepareTarget = NoCommit
  /\ built = {}
  /\ parent = "running"
  /\ server = "running"
  /\ runner = "idle"
  /\ gate = FALSE
  /\ activeKind = NoWork
  /\ pendingWork = NoWork

MainAdvance ==
  /\ mainCommit < MaxCommit
  /\ mainCommit' = mainCommit + 1
  /\ UNCHANGED <<runningCommit, distCommit, stagedCommit, prepareTarget, built,
                 parent, server, runner, gate, activeKind, pendingWork>>

Tick ==
  /\ runner = "idle"
  /\ runner' = "checking"
  /\ UNCHANGED <<mainCommit, runningCommit, distCommit, stagedCommit, prepareTarget,
                 built, parent, server, gate, activeKind, pendingWork>>

PlanNoDiff ==
  /\ runner = "checking"
  /\ mainCommit = runningCommit
  /\ runner' = "idle"
  /\ UNCHANGED <<mainCommit, runningCommit, distCommit, stagedCommit, prepareTarget,
                 built, parent, server, gate, activeKind, pendingWork>>

PlanDiff ==
  /\ runner = "checking"
  /\ mainCommit /= runningCommit
  /\ runner' = "planned"
  /\ UNCHANGED <<mainCommit, runningCommit, distCommit, stagedCommit, prepareTarget,
                 built, parent, server, gate, activeKind, pendingWork>>

SkipPlan ==
  /\ runner = "checking"
  /\ runner' = "idle"
  /\ UNCHANGED <<mainCommit, runningCommit, distCommit, stagedCommit, prepareTarget,
                 built, parent, server, gate, activeKind, pendingWork>>

Busy == activeKind /= NoWork \/ (TrackPending = TRUE /\ pendingWork /= NoWork)

SkipBusy ==
  /\ runner = "planned"
  /\ Busy
  /\ runner' = "idle"
  /\ UNCHANGED <<mainCommit, runningCommit, distCommit, stagedCommit, prepareTarget,
                 built, parent, server, gate, activeKind, pendingWork>>

LockAndPrepare ==
  /\ runner = "planned"
  /\ (CheckIdleAtLock = FALSE \/ activeKind = NoWork)
  /\ (TrackPending = FALSE \/ pendingWork = NoWork)
  /\ runner' = "preparing"
  /\ prepareTarget' = mainCommit
  /\ gate' = UseGate
  /\ UNCHANGED <<mainCommit, runningCommit, distCommit, stagedCommit, built,
                 parent, server, activeKind, pendingWork>>

PrepareFail ==
  /\ runner = "preparing"
  /\ runner' = "idle"
  /\ gate' = FALSE
  /\ stagedCommit' = NoCommit
  /\ prepareTarget' = NoCommit
  /\ UNCHANGED <<mainCommit, runningCommit, distCommit, built, parent, server, activeKind, pendingWork>>

PrepareSuccess ==
  /\ runner = "preparing"
  /\ runner' = "built"
  /\ stagedCommit' = prepareTarget
  /\ built' = built \cup {prepareTarget}
  /\ UNCHANGED <<mainCommit, runningCommit, distCommit, prepareTarget, parent,
                 server, gate, activeKind, pendingWork>>

RequestSwitch ==
  /\ runner = "built"
  /\ activeKind = NoWork
  /\ runner' = "requested"
  /\ UNCHANGED <<mainCommit, runningCommit, distCommit, stagedCommit, prepareTarget,
                 built, parent, server, gate, activeKind, pendingWork>>

ParentBeginUpdate ==
  /\ parent = "running"
  /\ runner = "requested"
  /\ parent' = "stoppingUpdate"
  /\ UNCHANGED <<mainCommit, runningCommit, distCommit, stagedCommit, prepareTarget,
                 built, server, runner, gate, activeKind, pendingWork>>

StopChildrenUpdate ==
  /\ parent = "stoppingUpdate"
  /\ runner /= "stopped"
  /\ server' = "stopped"
  /\ runner' = "stopped"
  /\ gate' = FALSE
  /\ pendingWork' = NoWork
  /\ UNCHANGED <<mainCommit, runningCommit, distCommit, stagedCommit, prepareTarget,
                 built, parent, activeKind>>

ParentSwap ==
  /\ parent = "stoppingUpdate"
  /\ runner = "stopped"
  /\ (CheckStaged = FALSE \/ stagedCommit /= NoCommit)
  /\ distCommit' = (IF CheckStaged = FALSE THEN mainCommit ELSE stagedCommit)
  /\ stagedCommit' = NoCommit
  /\ parent' = "startingUpdate"
  /\ UNCHANGED <<mainCommit, runningCommit, prepareTarget, built, server, runner,
                 gate, activeKind, pendingWork>>

ParentStartUpdate ==
  /\ parent = "startingUpdate"
  /\ runner = "stopped"
  /\ runningCommit' = distCommit
  /\ server' = "running"
  /\ runner' = "idle"
  /\ parent' = "running"
  /\ prepareTarget' = NoCommit
  /\ gate' = FALSE
  /\ pendingWork' = NoWork
  /\ UNCHANGED <<mainCommit, distCommit, stagedCommit, built, activeKind>>

DenyUpdate ==
  /\ parent \in {"stoppingRestore", "startingRestore"}
  /\ runner = "requested"
  /\ runner' = "idle"
  /\ gate' = FALSE
  /\ stagedCommit' = NoCommit
  /\ prepareTarget' = NoCommit
  /\ UNCHANGED <<mainCommit, runningCommit, distCommit, built, parent, server, activeKind, pendingWork>>

BeginRestore ==
  /\ parent = "running"
  /\ server = "running"
  /\ parent' = "stoppingRestore"
  /\ UNCHANGED <<mainCommit, runningCommit, distCommit, stagedCommit, prepareTarget,
                 built, server, runner, gate, activeKind, pendingWork>>

StopChildrenRestore ==
  /\ parent = "stoppingRestore"
  /\ runner /= "stopped"
  /\ server' = "stopped"
  /\ runner' = "stopped"
  /\ gate' = FALSE
  /\ stagedCommit' = NoCommit
  /\ prepareTarget' = NoCommit
  /\ pendingWork' = NoWork
  /\ UNCHANGED <<mainCommit, runningCommit, distCommit, built, parent, activeKind>>

ParentRestoreDone ==
  /\ parent = "stoppingRestore"
  /\ runner = "stopped"
  /\ parent' = "startingRestore"
  /\ UNCHANGED <<mainCommit, runningCommit, distCommit, stagedCommit, prepareTarget,
                 built, server, runner, gate, activeKind, pendingWork>>

ParentStartRestore ==
  /\ parent = "startingRestore"
  /\ runner = "stopped"
  /\ server' = "running"
  /\ runner' = "idle"
  /\ parent' = "running"
  /\ gate' = FALSE
  /\ pendingWork' = NoWork
  /\ UNCHANGED <<mainCommit, runningCommit, distCommit, stagedCommit, prepareTarget,
                 built, activeKind>>

Signal ==
  /\ parent /= "stopped"
  /\ parent' = "stopped"
  /\ server' = "stopped"
  /\ runner' = "stopped"
  /\ gate' = FALSE
  /\ pendingWork' = NoWork
  /\ UNCHANGED <<mainCommit, runningCommit, distCommit, stagedCommit, prepareTarget,
                 built, activeKind>>

Done ==
  /\ parent = "stopped"
  /\ runner = "stopped"
  /\ server = "stopped"
  /\ UNCHANGED vars

AcceptWork(k) ==
  /\ k \in WorkKinds
  /\ runner /= "stopped"
  /\ gate = FALSE
  /\ activeKind = NoWork
  /\ pendingWork = NoWork
  /\ pendingWork' = k
  /\ UNCHANGED <<mainCommit, runningCommit, distCommit, stagedCommit, prepareTarget,
                 built, parent, server, runner, gate, activeKind>>

BeginAcceptedWork(k) ==
  /\ k \in WorkKinds
  /\ runner /= "stopped"
  /\ pendingWork = k
  /\ activeKind = NoWork
  /\ (CheckAtStart = FALSE \/ gate = FALSE)
  /\ pendingWork' = NoWork
  /\ activeKind' = k
  /\ UNCHANGED <<mainCommit, runningCommit, distCommit, stagedCommit, prepareTarget,
                 built, parent, server, runner, gate>>

StartWork(k) ==
  /\ k \in WorkKinds
  /\ runner /= "stopped"
  /\ activeKind = NoWork
  /\ pendingWork = NoWork
  /\ (UseGate = FALSE \/ gate = FALSE)
  /\ activeKind' = k
  /\ UNCHANGED <<mainCommit, runningCommit, distCommit, stagedCommit, prepareTarget,
                 built, parent, server, runner, gate, pendingWork>>

EndWork ==
  /\ activeKind /= NoWork
  /\ activeKind' = NoWork
  /\ UNCHANGED <<mainCommit, runningCommit, distCommit, stagedCommit, prepareTarget,
                 built, parent, server, runner, gate, pendingWork>>

Next ==
  \/ MainAdvance
  \/ Tick
  \/ PlanNoDiff
  \/ PlanDiff
  \/ SkipPlan
  \/ SkipBusy
  \/ LockAndPrepare
  \/ PrepareFail
  \/ PrepareSuccess
  \/ RequestSwitch
  \/ ParentBeginUpdate
  \/ StopChildrenUpdate
  \/ ParentSwap
  \/ ParentStartUpdate
  \/ DenyUpdate
  \/ BeginRestore
  \/ StopChildrenRestore
  \/ ParentRestoreDone
  \/ ParentStartRestore
  \/ Signal
  \/ Done
  \/ (\E k \in WorkKinds : AcceptWork(k))
  \/ (\E k \in WorkKinds : BeginAcceptedWork(k))
  \/ (\E k \in WorkKinds : StartWork(k))
  \/ EndWork

Spec == Init /\ [][Next]_vars

NoWorkDuringSwitch ==
  (parent \in {"stoppingUpdate", "startingUpdate"} \/ gate) => activeKind = NoWork

NoPendingDuringSwitch ==
  (parent \in {"stoppingUpdate", "startingUpdate"} \/ gate) => pendingWork = NoWork

GateOnlyDuringSwitch ==
  gate => runner \in {"preparing", "built", "requested"}

SwapOnlyBuilt ==
  distCommit \in ({0} \cup built)

RunningMatchesDist ==
  runner /= "stopped" => runningCommit = distCommit

UpdateNeedsDiff ==
  runner \in {"planned", "preparing", "built", "requested"} => mainCommit /= runningCommit

TargetIsMain ==
  IF runner \in {"preparing", "built", "requested"}
  THEN (prepareTarget /= NoCommit /\ prepareTarget /= runningCommit /\ prepareTarget \in 0..mainCommit)
  ELSE TRUE

RestoreKeepsDist ==
  parent \in {"stoppingRestore", "startingRestore"} => distCommit = runningCommit

StartingUpdateIsNew ==
  parent = "startingUpdate" => distCommit /= runningCommit

GateClearedWhenIdle ==
  runner \in {"idle", "checking", "planned", "stopped"} => gate = FALSE

====
