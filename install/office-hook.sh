#!/bin/zsh
# Settings hooks for Session Office; install.sh adds them to ~/.claude/settings.json.
# A mod's hook on this event can be cut off by another plugin that runs first,
# so it lives here, where every settings hook runs.
#   office-hook.sh stop        Stop: leaves the background work still running at the
#                              end of a turn (subagents, shells, workflows) for the mod
#   office-hook.sh permission  PermissionRequest: tells the office the session
#                              waits on a permission dialog, then waits up to
#                              10 minutes for 允許 / 拒絕 from the page while the
#                              terminal dialog stays up; whichever answers first wins
dir="${OFFICE_HOOK_DIR:-$HOME/.claude/office/hook}"   # OFFICE_HOOK_DIR: for tests
# leftovers of sessions that have ended (title-* came from an older version)
find "$dir" \( -name 'title-*' -o \( -name 'perm-*' -o -name 'bg-*' -o -name 'settled-*' -o -name 'answered-*' \) -mtime +1 \) -delete 2>/dev/null
input=$(cat)
sid=$(print -r -- "$input" | grep -o '"session_id" *: *"[A-Za-z0-9-]*"' | head -1 | sed 's/.*"\([A-Za-z0-9-]*\)"$/\1/')
[ -n "$sid" ] || exit 0
hold_check='
import json, re, sys
e = json.load(sys.stdin)
if e.get("stop_hook_active"):
    sys.exit(0)
msg = re.sub(r"^```[\s\S]*?^```", "", e.get("last_assistant_message") or "", flags=re.M)
heads = re.findall(r"^#{1,3}[ \t]*(要你決定|待處理|Decisions for you|To-?dos?)[ \t]*$", msg, re.M)
if not heads:
    sys.exit(0)
# a reply that only clears the open questions with （沒有） is not a report
if heads == ["要你決定"] or heads == ["Decisions for you"]:
    tail = msg[msg.rfind("\n#", 0, len(msg)):] if "\n#" in msg else msg
    if re.fullmatch(r"\s*#{1,3}[^\n]*\n\s*[（(]?\s*(沒有|無|none)\s*[）)]?[。.]?\s*", tail, re.I):
        sys.exit(0)
# questions for the user go out now; only a round-up waits for the work
sec = re.split(r"^#{1,3}[ \t]*(?:要你決定|Decisions for you)[ \t]*$", msg, flags=re.M)
if len(sec) > 1 and re.search(r"^\s*\d+[.、)]\s*\S", sec[-1], re.M):
    sys.exit(0)
waits = []
for t in e.get("background_tasks") or []:
    if re.search(r"(^|[;&|(]\s*)sleep\s+\d{3,}\b|time\.sleep\(\s*\d{3,}", t.get("description") or ""):
        continue
    if t.get("status") and not re.search(r"running|pending", t["status"], re.I):
        continue
    if t.get("type") == "monitor" and re.match(r"live updates for artifact\b", t.get("description") or "", re.I):
        continue
    waits.append("背景工作「%s」" % ((t.get("description") or t.get("type") or "?").splitlines()[0][:60]))
if waits:
    print(json.dumps({"decision": "block", "reason": "這則回覆寫成了回報（有「## 要你決定」或「## 待處理」），但 %s 還在做。事情還沒回來前不要回報：把這輪改成一行「在等 %s」就結束，不列要你決定、不列待處理，等都回來再寫一次完整回報。例外：這輪是在回答使用者剛問你的事、剩下的工作要等使用者先回答才能繼續的題目，或你等的是團隊外的事（review、pipeline 這類長時間監看），就照原樣再送一次。這個提醒每輪只出現一次。" % ("、".join(waits), "、".join(waits))}, ensure_ascii=False))
'
# A reply written while earlier reports of this desk sit unread on the page is the one the user reads alone (the page
# folds the rest away): one that points back to an earlier report ("同上一則") leaves its content folded, so it is sent
# back once to be written whole (2026-12-22: "這一輪的內容同上一則" over four folded reports). $UNREAD is the bridge's
# list of this desk's unread reports.
merge_check='
import json, os, re, sys
e = json.load(sys.stdin)
if e.get("stop_hook_active"):
    sys.exit(0)
try:
    unread = json.load(open(os.environ.get("UNREAD", "")))
except Exception:
    sys.exit(0)
if not isinstance(unread, list) or not unread:
    sys.exit(0)
msg = re.sub(r"^```[\s\S]*?^```", "", e.get("last_assistant_message") or "", flags=re.M)
m = re.search(r"(同|如|見|參考|詳見|跟)\s*(上|前)\s*(一|面|述)?\s*(則|份|篇|個回報|輪的?回報|次的?回報)|內容同上|同上[。，,.]|\bsame as (the |my )?(last|previous|earlier) (one|report|reply)\b|\bsee (the |my )?(previous|last|earlier) (report|reply)\b|\bas (reported|said) (above|earlier|before)\b", msg, re.I)
if not m:
    sys.exit(0)
print(json.dumps({"decision": "block", "reason": "使用者還有 %d 則你的回報沒看（頁面把它們收起來，只完整顯示這則），這則卻寫了「%s」，指回舊回報。把這則改寫成完整的一份現況：還有用的結果、在等誰、還沒回答的題目（放在 ## 要你決定，連同選項）都寫進來，被推翻的不要寫，不要指回任何一則舊回報。這個提醒每輪只出現一次。" % (len(unread), m.group(0).strip())}, ensure_ascii=False))
'
# the answer to 允許: allow, plus the rules the prompt offered as "don't ask again" (rules and folders only, never a
# change of mode); a prompt that offers none (an ask rule, auto mode's block put to the person) is allowed this once
always_allow='
import json, sys
e = json.load(sys.stdin)
keep = [s for s in (e.get("permission_suggestions") or []) if isinstance(s, dict) and s.get("type") in ("addRules", "addDirectories") and s.get("behavior", "allow") == "allow"]
d = {"behavior": "allow"}
if keep:
    d["updatedPermissions"] = keep
print(json.dumps({"hookSpecificOutput": {"hookEventName": "PermissionRequest", "decision": d}}, ensure_ascii=False))
'
case "$1" in
  stop)
    zmodload zsh/datetime
    mkdir -p "$dir"
    print -r -- "{\"at\":${$(( EPOCHREALTIME * 1000 ))%.*},\"event\":$input}" > "$dir/bg-$sid.json"
    # A report written while the session's own background work still runs is not the last word: send it back once
    # to end with one line on what it waits for; the work's notification brings it back. Members are not checked
    # here: a lead sent back would wait on their message however long they take (the mod holds its desk 3 minutes).
    out=$(print -r -- "$input" | python3 -I -c "$hold_check" 2>/dev/null)
    [ -n "$out" ] || out=$(print -r -- "$input" | UNREAD="${dir:h}/unread/$sid.json" python3 -I -c "$merge_check" 2>/dev/null)
    [ -n "$out" ] && print -r -- "$out"
    ;;
  permission)
    mkdir -p "$dir"
    zmodload zsh/datetime
    started=${$(( EPOCHREALTIME * 1000 ))%.*}
    answer="$dir/answer-$sid.json" settled="$dir/settled-$sid"
    rm -f "$answer"
    print -r -- "{\"at\":$started,\"event\":$input}" > "$dir/perm-$sid.json"
    for i in {1..1200}; do   # 10 minutes; the page stops offering 允許／拒絕 after that (PERM_PAGE_MS)
      # Two calls of one turn ask at once: each hook writes the same file, so the page sees one request and the
      # other's dialog waited unseen in the terminal (2026-12-25, two delete_artifact calls). The one not in the
      # file waits its turn, then asks anew, once the first's call has returned (the mod marks it settled).
      cur=$(grep -Eo '"at":[0-9]+' "$dir/perm-$sid.json" 2>/dev/null | head -1 | tr -dc 0-9)
      if [ -n "$cur" ] && [ "$cur" != "$started" ]; then
        st=0
        [ -f "$settled" ] && st=$(<"$settled")
        # the mod writes settled once the call in the file returns; one that never did is over after the 10-minute wait
        if [ "${st:-0}" -ge "$cur" ] || [ $(( ${$(( EPOCHREALTIME * 1000 ))%.*} - cur )) -gt 600000 ]; then
          started=${$(( EPOCHREALTIME * 1000 ))%.*}
          rm -f "$answer"
          print -r -- "{\"at\":$started,\"event\":$input}" > "$dir/perm-$sid.json"
        fi
        sleep 0.5
        continue
      fi
      if [ -f "$answer" ] && grep -Eq "\"for\": *${started}[,} ]" "$answer"; then
        behavior=$(grep -Eo '"behavior": *"[a-z]+"' "$answer" | grep -Eo '(allow|deny)')
        rm -f "$answer"
        print -r -- "$started" > "$dir/answered-$sid"   # the mod sends the desk back to work now, not when the call ends
        case "$behavior" in
          # 允許 on the page is the terminal's "don't ask again": the rules the prompt offers are saved with the allow
          allow) print -r -- "$input" | python3 -I -c "$always_allow" 2>/dev/null || print -r -- '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}' ;;
          deny) print -r -- '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"deny","message":"The user denied this in Session Office."}}}' ;;
        esac
        exit 0
      fi
      # answered in the terminal: the mod marks the call settled
      [ -f "$settled" ] && [ "$(<"$settled")" -ge "$started" ] && exit 0
      sleep 0.5
    done
    ;;
esac
exit 0
