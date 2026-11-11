# Bundled Office format resources

These are internal resources for the code-published Office tools, not uploaded
platform Skills and not Codex skills. They never enter `control_skills`.

`upstream.json` pins the Anthropic `skills` repository commit and SHA-256 of each
unmodified vendored file. Each format retains its original Apache-2.0 license.
Only `SKILL.md` and the license are vendored; upstream helper scripts are not
installed or executed. EAP's runtime guidance explicitly lists the available
libraries and replaces upstream environment-specific commands with the fixed
generation/recalculation/preview pipeline. EAP adaptations live outside the
vendored files, in `artifact_service.py` and `infra/artifacts/task.py`.

Models read the relevant format resource in the trusted generation worker.
Copies are also bundled in the immutable task image. Updating these resources
requires a reviewed code change and image rebuild, not an admin upload.
