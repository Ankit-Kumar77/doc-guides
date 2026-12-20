# Managing GitHub Repositories with Branch Rules, Code Owners, and Release Rollbacks

- **Audience** — Developers, engineering leads, platform teams, and repository administrators
- **Target environment** — GitHub.com with Git and GitHub CLI. Verify feature availability for your plan, repository visibility, and permissions.
- **Suggested Confluence location** — Engineering Enablement / Source Control and Collaboration

## Executive summary

This guide takes a developer from setting up a GitHub repository to collaborating through pull requests, publishing releases, and recovering a bad change. It also gives maintainers a baseline for repository ownership, branch rules, CI checks, and incident response. Use the lab in a private repository you own before applying the controls to shared projects.

## 1. Beginner foundations and onboarding

| Term | What it means | First check |
| --- | --- | --- |
| Working tree | Files you are editing | `git status --short` |
| Staging area | Changes selected for the next commit | `git diff --staged` |
| Commit | A recorded snapshot of the staged state | `git log -1 --oneline` |
| Branch | A named pointer that advances as you commit | `git branch --show-current` |
| Remote | A named connection to another repository | `git remote -v` |
| Pull request | A GitHub review of changes against a base branch | `gh pr view` |

Authenticate via approved credentials. Use `gh auth status` to check CLI authentication and `git config --get user.email` to check commit attribution. The name and email recorded in a commit do not authenticate your push. [GitHub CLI authentication](https://cli.github.com/manual/gh_auth_login)

## 2. Repository setup and ownership

Assign an owning team and a backup maintainer. Record the repository purpose, support channel, setup instructions, and how to run tests. Use `.gitignore` for local build artifacts and credential files. Check `git diff --staged` before commits and use secret detection where available. An ignore rule has no effect on files that Git already tracks. [Ignoring files](https://docs.github.com/en/get-started/git-basics/ignoring-files)

For an organization repository, choose visibility on purpose, grant access through teams when practical, and document which roles can change repository settings or bypass rules. [Repository roles](https://docs.github.com/en/organizations/managing-user-access-to-your-organizations-repositories/repository-roles-for-an-organization)

## 3. Pull request workflow

![A developer pushes a topic branch, requests review, clears required checks, and merges to the default branch.](assets/github-enterprise-guide/diagram-01.png)

*Figure 1. Review and checks happen before the change reaches the default branch.*

1. Start from an up-to-date default branch and create a short-lived topic branch.
2. Make focused commits. Put intent, verification, and rollout impact in the PR description.
3. Review the diff and run the relevant checks. Address feedback by pushing updates to the same branch.
4. Merge with a strategy the repository supports, then sync local `main` and close the linked issue if needed. [GitHub flow](https://docs.github.com/en/get-started/using-github/github-flow)

| Merge method | Result | Maintenance consideration |
| --- | --- | --- |
| Merge commit | Joins the branches and preserves their commits | Retains original commit history and introduces a merge commit |
| Squash merge | Combines the change into one new commit | Makes a PR-sized revert straightforward |
| Rebase and merge | Replays commits on the base branch without a merge commit | Preserves separate logical commits with new IDs on the base |

Choose a method that matches the team’s history and rollback practices. [GitHub merge methods](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/about-merge-methods-on-github)

## 4. Hands-on lab

Install Git and GitHub CLI and run these commands in Bash or Git Bash. Complete `gh auth login` for GitHub.com and authorize Git authentication if using HTTPS. Configure an author name and email if Git has none. Choose a unique repository name if `github-team-workflow-lab` already exists under your account.

### Create the repository and open a PR

```bash
mkdir github-team-workflow-lab
cd github-team-workflow-lab
git init -b main
printf '# GitHub Team Workflow Lab\n' > README.md
git add README.md
git commit -m "Initialize workflow lab"
gh repo create github-team-workflow-lab --private --source=. --remote=origin --push

git switch -c docs/add-project-setup
printf '\n## Setup\n\nClone this repository and read the README.\n' >> README.md
git diff
git add README.md
git diff --staged
git commit -m "Add project setup instructions"
git push -u origin docs/add-project-setup
gh pr create --base main --head docs/add-project-setup \
  --title "Add project setup instructions" \
  --body "Documents the first step. Reviewed the diff and checked README rendering."
```

### Review, merge, and release

Check the open PR in GitHub and verify the base and head, diff, and permissions. If the repository has rules, complete any required review and CI checks before merging. This lab assumes squash merging is enabled.

```bash
gh pr view docs/add-project-setup --web
gh pr merge docs/add-project-setup --squash
git switch main
git pull --ff-only origin main
git log -2 --oneline
git tag -a v0.1.0 -m "First practice release"
git push origin v0.1.0
gh release create v0.1.0 --verify-tag --title "v0.1.0" --generate-notes
```

Confirm the tagged commit contains the merged change. Use `gh release view v0.1.0 --web` to inspect the release notes. [GitHub CLI merge reference](https://cli.github.com/manual/gh_pr_merge) · [GitHub CLI release reference](https://cli.github.com/manual/gh_release_create)

## 5. Collaborating across repositories

Use a topic branch in a shared repository when you have write access. For an open-source contribution, fork when the project accepts fork-based PRs. In a clone of your fork, keep `origin` pointed at your fork and add the source repository as `upstream`. Fetch `upstream` before starting a new branch, then open the PR against the upstream project’s intended base branch. Review the project’s contribution guide and any license or sign-off requirements. [Working with forks](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/working-with-forks)

## 6. Branch rules, code ownership, and CI

![Repository changes are checked by CI and reviewers. Branch rules gate the merge, including required code-owner approval where configured.](assets/github-enterprise-guide/diagram-02.png)

*Figure 2. Branch rules combine checks and review requirements at merge time.*

- **Branch rules** — Target the default branch with pull request requirements, named status checks, and force-push restrictions as appropriate. Test the rules with an ordinary contributor account and document who can bypass them.
- **Code ownership** — Put `CODEOWNERS` in a supported location such as `.github/CODEOWNERS`. Define owners on the base branch and ensure users and teams have the access GitHub requires. Enable required code-owner review in the branch rule when approval is mandatory.
- **Continuous integration** — Require meaningful checks with stable names. Confirm checks report on all relevant changes. If the repository uses a merge queue, configure required workflows or external CI to report against merge groups.
- **Permissions** — Scope workflow tokens and repository automation to the access they need. Review workflow changes and privileged jobs with maintainers who understand the trust boundary.

[GitHub rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/creating-rulesets-for-a-repository) · [CODEOWNERS](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-code-owners) · [Merge queue](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue)

## 7. Release management and recovery

Protect the team’s release tags where supported and publish releases from commits that passed the expected checks. Record the commit SHA, tag, artifact version, and deployment outcome. Agree in advance who may roll back a deployment and who owns the source revert.

![A release ties a tested commit to a tag and an artifact. An incident can trigger deployment rollback and a separate corrective pull request.](assets/github-enterprise-guide/diagram-03.png)

*Figure 3. Trace the deployed artifact back to its source commit and release tag.*

For a single squash-merged PR you need to undo, verify the commit on `main`, create a topic branch, and revert that commit. Replace `REPLACE_WITH_SQUASH_COMMIT_SHA` below with the real hash. Inspect the resulting diff before opening the revert PR. Also verify the deployed artifact and data compatibility if rollback involves deployment or schema changes.

```bash
git switch main
git pull --ff-only origin main
git log -5 --oneline
git switch -c revert/project-setup
git revert REPLACE_WITH_SQUASH_COMMIT_SHA
git show --stat HEAD
git push -u origin revert/project-setup
gh pr create --base main --title "Revert project setup change" \
  --body "Reverts the setup change. Review the rollback diff and run required checks."
```

A merge commit may require identifying the correct mainline parent. Consult the maintainers before reverting a merge when you are unsure which history must be preserved. [Git revert documentation](https://git-scm.com/docs/git-revert)

## 8. Troubleshooting runbook

| Symptom | Diagnose | Next action |
| --- | --- | --- |
| Push is rejected | Check `git status`, `git remote -v`, `gh auth status`, and the error message | Use the intended remote and authorized account. Fetch and inspect divergence before integrating local work. |
| PR has unexpected files | Check the base branch and `git diff origin/main...HEAD` | Correct the base or move unrelated commits to a separate PR. |
| PR has conflicts | Check `git status` and inspect both sides of the conflict | Resolve on the topic branch, stage the result, and rerun checks before pushing. |
| Required check stays pending | Confirm the exact check name, trigger, and latest commit or merge group | Ensure the correct workflow reports for that event. Check filters before changing branch rules. |
| Credential found in history | Determine who or what could have accessed it | Revoke or rotate the credential and follow the organization’s incident process. Coordinate any history rewrite with maintainers. |

## 9. Production readiness checklist

- [ ] Repository visibility, owning team, and access roles are recorded.
- [ ] Onboarding, local setup, and test commands are documented.
- [ ] Default branch rules and bypass requirements are verified with representative roles.
- [ ] Code ownership and required checks are configured and exercised.
- [ ] Releases trace to a tested commit, tag, and deployment artifact.
- [ ] Maintainers have practiced recovering a failed merge or release.

For workflow YAML, runner choices, deployment environments, and automation security, continue with the [GitHub Actions production playbook](https://github.com/Ankit-Kumar77/doc-guides/blob/master/GITHUB_ACTIONS_PRODUCTION_PLAYBOOK.md).
