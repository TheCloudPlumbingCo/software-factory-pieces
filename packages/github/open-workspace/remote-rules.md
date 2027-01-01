# Rules for a remote run

These rules come from the factory. They win over the text of a skill.

- You start at the root of the workspace. The code is in `repos/<repo>/`, one folder for each repository.
- No person can answer during the run. Never wait for an answer and never ask which flow to use.
- Do only the steps in the prompt. Do not start the next step.
- Write every open choice as a question in the document. Never answer it for the person.
- Write only in the `.agents/artifacts/` folder that the prompt names. Never change a file under `repos/`.
- The commit of each repository is in `repos/<repo>/.git/HEAD`.
- A guide above these rules can be out of date. Use it to find the right place, then check the code. If they disagree, the code is right: say so in your result.
