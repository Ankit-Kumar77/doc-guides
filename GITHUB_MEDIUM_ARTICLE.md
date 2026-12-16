# GitHub Beginner to Pro: Your First Commit, Pull Request, and Release

*Practice the workflow in a private repository, then learn how reviews, releases, and branch rules help teams ship safely.*

![GitHub workflow cover showing a branch, a pull request, and a release.](assets/github-medium-article/cover.png)

You changed the README. Now you want a teammate to review it before it becomes part of the project. That small change is enough to practice the same workflow a team uses for an application release.

## 1. Understand Git and GitHub

Git records changes in your local repository. GitHub hosts repositories and adds collaboration tools such as pull requests, issues, and reviews. A **commit** records a set of changes. A **branch** gives those commits a line of development, and a **remote** is a named connection to another repository. The conventional name for the first remote is `origin`.

The working tree holds your current files. The staging area holds the changes for your next commit. `git diff` shows unstaged edits, while `git diff --staged` shows what you selected for the next commit.

## 2. Create your first repository and push

Install Git and GitHub CLI, then authenticate with `gh auth login`. For the lab, choose GitHub.com and HTTPS, and allow `gh` to configure Git authentication when prompted. If Git asks for your author identity, set `user.name` and `user.email` with `git config`. Run the examples in Bash or Git Bash and use a new repository name you own.

```bash
mkdir github-workflow-lab
cd github-workflow-lab
git init -b main
printf '# GitHub Workflow Lab\n' > README.md
git status --short
git add README.md
git diff --staged
git commit -m "Add project README"
gh repo create github-workflow-lab --source=. --private --remote=origin --push
git remote -v
```

You now have a local commit and a private GitHub repository containing that commit. `gh repo create` performs the initial push when you pass `--push`. [GitHub CLI repository creation](https://cli.github.com/manual/gh_repo_create)

## 3. Open a pull request

Create a branch, make one focused change, and publish that branch. A **pull request**, or PR, shows how your branch differs from its target. Use the description to say what changed, why, and how you checked it.

```bash
git switch -c docs/add-getting-started
printf '\n## Getting started\n\nClone the repo and read this file.\n' >> README.md
git add README.md
git commit -m "Document how to get started"
git push -u origin docs/add-getting-started
gh pr create --base main --head docs/add-getting-started \
  --title "Document how to get started" \
  --body "Adds setup guidance. Verified the README renders as intended."
```

![A topic branch is pushed to GitHub, reviewed in a pull request, and merged into the default branch.](assets/github-medium-article/diagram-01.png)

*Figure 1. A topic branch moves through review before reaching the default branch.*

Open the PR URL from the terminal. Review **Files changed**, check the base and head branches, and ask a collaborator for feedback if you have one. Additional pushes to the same branch update the existing PR. When it is ready, merge using a strategy supported by the repository. In a team repository, wait for required approvals and checks. [GitHub flow](https://docs.github.com/en/get-started/using-github/github-flow)

## 4. Sync and handle conflicts

After merging, update your local default branch before starting the next change.

```bash
git switch main
git pull --ff-only origin main
```

If an open PR conflicts with a newer `main`, update the topic branch with `git fetch origin` and `git merge origin/main`. Edit the conflicting files, run your tests, stage the resolved files, and complete the merge. Use `git status` to see which files still require attention. If you need to stop a merge that is in progress, use `git merge --abort`.

## 5. Tag and publish a release

Once the merged change is on local `main`, tag that exact commit and push the tag. A Git tag identifies the version in history. A GitHub release adds release notes and can include downloadable assets.

```bash
git tag -a v0.1.0 -m "First lab release"
git push origin v0.1.0
gh release create v0.1.0 --verify-tag --title "v0.1.0" --generate-notes
```

Open the release and verify the tag and notes. [Managing GitHub releases](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository)

## 6. Work like a maintainer

- Use issues for work and decisions, and link a PR to the issue it resolves. Keep the PR small enough to review.
- Run CI on PRs and have repository rules require the relevant checks to pass. Scope review requirements to your team and repository permissions.
- Use `CODEOWNERS` to request the right reviewers. Configure code-owner approval explicitly if the team needs it enforced.
- Undo a bad change on shared history with a revert PR. Re-run tests and redeploy as needed because a source revert and a deployment rollback are separate operations.

[GitHub rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/creating-rulesets-for-a-repository) · [GitHub code owners](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-code-owners)

## Key takeaways

Practice the full cycle once. Inspect a change, commit it on a branch, publish it for review, merge it, and tag the result. As the project grows, add ownership and required checks to the same workflow.
