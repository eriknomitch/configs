#!/usr/bin/env bash
# Claude Code MessageDisplay hook: turn {color}...{/} tags in assistant text
# into ANSI SGR codes on screen. Display-only; the transcript keeps the tags.
#
# Colors: {red} {green} {yellow} {blue} {magenta} {cyan} {white} {gray},
#   {bright-<color>}, {#rrggbb}, {c:0-255}; prefix with bg: for a background.
# Styles: {bold} {dim} {italic} {underline} {reverse} {strike}.
# {/} resets. Colors reset at each line end. Tags inside `inline code` are left as-is.
#
# Switches (checked on every call, no restart needed):
#   touch ~/.claude/hooks/ansi-color.off   pass text through unchanged
#   touch ~/.claude/hooks/ansi-color.glow  render Markdown with glow first (experimental)

[ -e ~/.claude/hooks/ansi-color.off ] && exit 0

render() {
  if [ -e ~/.claude/hooks/ansi-color.glow ]; then
    CLICOLOR_FORCE=1 glow -s "$(dirname "$(readlink -f "$0")")/glow-style.json" -w 0 -
  else
    cat
  fi
}

jq -j '.delta' | render | perl -pe '
  BEGIN {
    %c = (black=>30, red=>31, green=>32, yellow=>33, blue=>34, magenta=>35, cyan=>36, white=>37, gray=>90);
    $c{"bright-$_"} = $c{$_} + 60 for qw(red green yellow blue magenta cyan white);
    %s = (bold=>1, dim=>2, italic=>3, underline=>4, reverse=>7, strike=>9);
  }
  sub sgr {
    my ($bg, $t) = @_;
    return ($bg ? 48 : 38) . ";2;" . join(";", map { hex } unpack "(A2)3", $1) if $t =~ /^#([0-9a-fA-F]{6})$/;
    return ($bg ? 48 : 38) . ";5;$1" if $t =~ /^c:(\d{1,3})$/ && $1 <= 255;
    return $c{$t} + ($bg ? 10 : 0) if exists $c{$t};
    return $s{$t} if !$bg && exists $s{$t};
    return;
  }
  # Odd-numbered pieces split on backticks are inline code; leave them as-is.
  @p = split /(`)/, $_, -1; $in = 0;
  for (@p) {
    if ($_ eq "`") { $in = !$in; next }
    next if $in;
    s/\{(bg:)?(#[0-9a-fA-F]{6}|c:\d+|[\w-]+)\}/defined($n = sgr($1, $2)) ? "\e[${n}m" : $&/ge;
    s/\{\/\}/\e[0m/g;
  }
  $_ = join "", @p;
  s/(?=\n)/\e[0m/ if /\e\[/;
' | jq -Rs '{hookSpecificOutput: {hookEventName: "MessageDisplay", displayContent: .}}'
