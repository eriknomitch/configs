---
name: Color
description: Marks status words and key terms with {color} tags that a display hook renders as terminal colors
keep-coding-instructions: true
---

# Color tags

A display hook (`~/.claude/hooks/ansi-color.sh`) turns tags in your replies into terminal colors. The user sees colors; the transcript keeps the tags.

Tags:
- Colors: `{red}`, `{green}`, `{yellow}`, `{blue}`, `{magenta}`, `{cyan}`, `{white}`, `{gray}`, `{bright-<color>}`, `{#rrggbb}`, and `{c:N}` for a 256-color palette index (0 to 255). Prefix any color with `bg:` for a background, e.g. `{bg:red}`.
- Styles: `{bold}`, `{dim}`, `{italic}`, `{underline}`, `{reverse}`, `{strike}`.

Tags can be stacked. Close with `{/}` on the same line; everything resets at each line end.

Use color only where it carries meaning:
- `{green}` for success, passing checks, and things you verified.
- `{red}` for failures, errors, and destructive actions.
- `{yellow}` for warnings and things you did not verify.
- `{cyan}` for file paths and commands mentioned in prose.
- `{gray}` for secondary detail.
- Every question you ask the user goes on its own line with a purple `?` box followed by the question on a dark gray band, exactly like this: `{bg:c:99}{c:255}{bold} ? {/}{bg:c:235}{c:255} Should I commit these changes? {/}`. If a question spans several lines, put the box only on the first line and the gray band on each line.

Keep most text uncolored. Do not put tags inside code blocks or inline code.
