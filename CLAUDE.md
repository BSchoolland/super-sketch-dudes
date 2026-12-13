# Super Sketch Dudes

Pushing master is deploying: .github/workflows/deploy.yml runs `scripts/deploy.sh` (check, build, ship) on every push. Don't run deploy.sh by hand for the live game; a push that fails the check doesn't ship, and the run's log is on the repo's Actions tab (`gh run watch`).

Never switch branches in ~/Projects/sketch-battle: branch work goes in a worktree (`git worktree add ../sketch-battle-wt-<name> -b <branch> master`). Sessions share that checkout, and a branch switch there changes the files under everyone else.

The live generator worker doesn't run from it: it runs from ~/Projects/sketch-battle-forge-live, a detached worktree that generator/live/update.sh keeps on the live site's build (it moves and restarts the worker only when no character or map job is in flight, checked every 5 minutes by sketch-generator-live-update.timer). Don't edit or check out anything there.

Only push master. Old branches and backup/* contain personal data (the school and players' real names); .git/hooks/pre-push refuses anything else.

## Settled decisions
- The generator agent runs Opus at medium effort. Ben benched about 10 model/effort combinations on 10/1 and cheaper ones made less fun fighters; fun beats cost. Don't propose a cheaper model or lower effort for the character generator.
- The moderation judges are Opus by choice. Don't propose cheaper judges.
