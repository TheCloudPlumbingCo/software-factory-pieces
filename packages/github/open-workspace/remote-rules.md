# Rules for a remote run

These rules come from the factory. They win over the text of a skill.

- This is a remote run. No person can answer. Follow "Remote Runs" in the `rpi` skill.
- You start at the root of the workspace. The code is in `repos/<repo>/`, one folder for each repository.
- The commit of each repository is in `repos/<repo>/.git/HEAD`.
- Write only in the `.agents/artifacts/` folder that the prompt names. Never change a file under `repos/`.
- A guide above these rules can be out of date. Use it to find the right place, then check the code. If they disagree, the code is right: say so in your result.
