//! An intent from the idea to the main branch, on the real engine, with a `claude` of this test in place of the user's.

use super::*;

const REQUIREMENTS: &str = "# The month\n\n## 1. Context\n\nAdded up by hand today.\n\n## 2. Users\n\nMe, once a month.\n\n## 3. Goals\n\nLess than a minute.\n\n## 4. Requirements\n\n- **R1 · See the month.** The month's transactions.\n  - **C1** · It shows.\n  - **C2** · A month with none says so.\n\n## 5. Out of scope\n\nPrinting.\n\n## 6. Constraints\n\nNone.\n\n## 7. Assumptions\n\n- **A1** · In one currency.\n";
const SPEC: &str = "# The month\n\n## 1. Approach\n\nOne more page.\n\n## 2. What was found\n\nPages are in one folder (origin).\n\n## 3. Parts affected\n\nThe page.\n\n## 4. Data and contracts\n\nNone.\n\n## 5. Dependencies\n\nNothing new.\n\n## 6. Where it is tested\n\n- **C1** · On the page.\n- **C2** · On the page, with an empty month.\n\n## 7. Alternatives and risks\n\nNone.\n\n## 8. Choices made by the agent\n\n- **D1 · Where.** A page of its own, since the home is full.\n";
const P: &str = "finannze";

/// One turn for each line it gets. It waits while there is a file `hold`. In a folder of a work unit it writes the
/// files; anywhere else it only answers.
const CLAUDE: &str = r#"case "$1" in mcp|--version) exit 0;; esac
root='ROOT'
all="$*"
say() { printf '%s\n' "$1"; }
while read -r line; do
  case "$line" in *control_request*) say '{"type":"result","subtype":"success","is_error":false,"result":"","session_id":"s-1"}'; exit 0;; esac
  say '{"type":"system","subtype":"init","apiKeySource":"none","session_id":"s-1"}'
  say '{"type":"assistant","message":{"content":[{"type":"text","text":"Reading what there is."}]},"session_id":"s-1"}'
  n=0
  while [ -e "$root/hold" ] && [ $n -lt 300 ]; do sleep 0.1; n=$((n+1)); done
  said='All **done**.'
  tool=''
  case "$all" in
    *--system-prompt*) said='{\"findings\": [], \"risk\": \"\"}';;
    *) case "$PWD" in *worktrees*)
      case "$line" in
        *"acceptance tests of this work unit"*) echo 'grep -q 3 sum.txt' > sum.test.sh; tool=sum.test.sh;;
        *) if [ -e sum.test.sh ]; then echo 3 > sum.txt; tool=sum.txt; else echo base > base.txt; tool=base.txt; fi;;
      esac;; esac;;
  esac
  [ -n "$tool" ] && say "{\"type\":\"assistant\",\"message\":{\"content\":[{\"type\":\"tool_use\",\"name\":\"Write\",\"input\":{\"file_path\":\"$PWD/$tool\"}}]},\"session_id\":\"s-1\"}"
  say "{\"type\":\"assistant\",\"message\":{\"content\":[{\"type\":\"text\",\"text\":\"$said\"}]},\"session_id\":\"s-1\"}"
  say "{\"type\":\"result\",\"subtype\":\"success\",\"is_error\":false,\"result\":\"$said\",\"session_id\":\"s-1\"}"
done"#;

impl Demo {
    /// With a repo to work in, and an agent that has Forge.
    async fn factory(width: u16, height: u16) -> Self {
        let mut d = Self::new(width, height).await;
        let root = d.home.path().to_path_buf();
        d.driver.watch();
        stand_in(&root, "claude", &CLAUDE.replace("ROOT", &root.to_string_lossy()));
        fs::create_dir_all(root.join("no-user")).unwrap();
        fs::write(
            root.join("no-user/.claude.json"),
            r#"{"mcpServers":{"forge":{"command":"x"}}}"#,
        )
        .unwrap();
        // the engine makes repos of its own, and asks git who the user is
        fs::write(
            root.join("no-user/.gitconfig"),
            "[user]\nname = Test\nemail = test@example.com\n",
        )
        .unwrap();
        let repo = d.code.path().to_path_buf();
        fs::write(repo.join("old.test.sh"), "true").unwrap();
        for args in [
            &["init", "-q", "-b", "main"][..],
            &["config", "user.name", "Test"],
            &["config", "user.email", "test@example.com"],
            &["add", "-A"],
            &["commit", "-qm", "init"],
        ] {
            let mut git = Command::new("git");
            let done = git
                .arg("-C")
                .arg(&repo)
                .args(args)
                .env("HOME", root.join("no-user"))
                .status()
                .unwrap();
            assert!(done.success(), "git {args:?}");
        }
        d.call(
            "project.save-settings",
            json!({ "project": P, "folder": repo, "review": { "spec": false } }),
        )
        .await;
        d.rest().await;
        d
    }
    /// As the agent.
    async fn agent(&self, action: &str, name: &str, more: Value) -> Value {
        let mut input = json!({ "project": P, "intent": name });
        for (k, v) in more.as_object().unwrap() {
            input[k] = v.clone();
        }
        let mut call = self.client.open(action, input, Some("claude-code".into())).await;
        loop {
            match call.next().await {
                forge_protocol::client::Part::Done(v) => return v,
                forge_protocol::client::Part::Failed(e) => panic!("{action}: {}", e.message),
                _ => {}
            }
        }
    }
    async fn user(&self, action: &str, name: &str, more: Value) -> Value {
        let mut input = json!({ "project": P, "intent": name });
        for (k, v) in more.as_object().unwrap() {
            input[k] = v.clone();
        }
        self.call(action, input).await
    }
    async fn intent(&self, more: Value) -> String {
        let mut input = json!({ "project": P, "idea": "See the month, with what was spent in each category" });
        for (k, v) in more.as_object().unwrap() {
            input[k] = v.clone();
        }
        let v = self.call("intent.create", input).await;
        v["intent"]["ref"].as_str().unwrap().to_string()
    }
    async fn stage_of(&self, name: &str) -> (String, String, Value) {
        let v = self.user("intent.get", name, json!({})).await;
        let s = &v["intent"]["stage"];
        let of = |k: &str| s[k].as_str().unwrap_or_default().to_string();
        (of("id"), of("state"), s["waitingFor"].clone())
    }
    /// At the construction, with everything approved.
    async fn planned(&self) -> String {
        let name = self
            .intent(json!({ "profile": "feature", "type": "feat", "title": "See the month" }))
            .await;
        self.agent("intent.next", &name, json!({})).await;
        self.agent("interview.close", &name, json!({})).await;
        self.agent("intent.next", &name, json!({})).await;
        let doc = json!({ "document": "requirements", "text": REQUIREMENTS, "base": 0 });
        self.agent("intent.submit", &name, doc).await;
        self.user("intent.decide", &name, json!({ "what": "prd", "version": 1 }))
            .await;
        self.user("intent.decide", &name, json!({ "what": "level", "level": "auto" }))
            .await;
        self.agent("intent.next", &name, json!({})).await;
        let doc = json!({ "document": "spec", "text": SPEC, "base": 0, "requirements": 1 });
        self.agent("intent.submit", &name, doc).await;
        self.user("intent.decide", &name, json!({ "what": "spec", "version": 1 }))
            .await;
        self.agent("intent.next", &name, json!({})).await;
        self.agent("intent.plan", &name, json!({ "units": units(), "base": 0, "spec": 1 }))
            .await;
        name
    }
    /// Its page, on the screen.
    async fn go(&mut self, name: &str) {
        self.app.cx.go(super::super::Target::Intent(P.into(), name.into()));
        self.app.look();
        self.rest().await;
    }
    /// The screen as it is, at each size in both languages.
    async fn pages(&mut self, name: &str) {
        if std::env::var_os("FORGE_DUMP").is_none() {
            return;
        }
        let was = self.drawn.area;
        for (language, l) in [(Lang::Pt, "pt"), (Lang::En, "en")] {
            lang::choose(language);
            for (w, h) in [(60, 18), (80, 24), (120, 40)] {
                self.size(w, h).await;
                self.dump(&format!("i-{l}-{name}"));
            }
        }
        self.size(was.width, was.height).await;
    }
    /// A click on the last line that has it.
    async fn click(&mut self, text: &str) {
        let shown = self.shows();
        let found = shown.lines().enumerate().filter(|(_, l)| l.contains(text)).last();
        let (y, l) = found.unwrap_or_else(|| panic!("no “{text}” to click in:\n{shown}"));
        let x = crate::text::width(&l[..l.rfind(text).unwrap()]) + 1;
        self.app.mouse(&MouseEvent {
            kind: MouseEventKind::Down(MouseButton::Left),
            column: x as u16,
            row: y as u16,
            modifiers: KeyModifiers::NONE,
        });
        self.rest().await;
    }
    /// What was asked of the stand-ins.
    fn called(&self) -> String {
        fs::read_to_string(self.home.path().join("called.log")).unwrap_or_default()
    }
    fn hold(&self, on: bool) {
        let file = self.home.path().join("hold");
        if on {
            fs::write(file, "").unwrap()
        } else {
            fs::remove_file(file).unwrap()
        }
    }
}

fn units() -> Value {
    json!([
        { "key": "base", "title": "The base", "description": "The base is there.", "criteria": [], "repos": [], "depends_on": [] },
        { "key": "sum", "title": "The sum shows", "description": "It shows.", "criteria": ["C1", "C2"], "repos": [], "depends_on": ["base"] },
    ])
}

#[test]
fn the_programs_of_the_engine_are_those_of_the_test() {
    with(|| async {
        let d = Demo::factory(120, 40).await;
        let v = d.call("agent.choices", json!({ "project": P })).await;
        let all = v["agents"].as_array().unwrap();
        assert!(!all.is_empty(), "{v}");
        // only the settings of this test say that one has Forge
        for a in all {
            assert_eq!(a["registered"] == true, a["id"] == "claude-code", "{a}");
        }
    });
}

#[test]
fn an_intent_goes_from_the_idea_to_its_requirements() {
    with(|| async {
        let mut d = Demo::factory(120, 40).await;
        d.press("4").await;
        d.has("No intents yet");
        // from the idea, with nothing started
        d.press("n").await;
        d.has("Finannze");
        d.click("Finannze").await;
        d.click("An idea").await;
        d.write("See the month").await;
        d.press("Tab Tab").await;
        while !d.shows().contains("‹ Only create ›") {
            d.press("Right").await;
        }
        d.pages("intent-new").await;
        d.press("Ctrl+s").await;
        d.has("Intent 0001 created");
        d.has("Ready for the agent");
        d.has("forge continue 0001 --project finannze");
        d.pages("intent-ready").await;

        let name = "0001-see-the-month";
        d.agent("intent.next", name, json!({})).await;
        let said =
            json!({ "profile": "feature", "type": "feat", "title": "The month", "reason": "It is new behavior" });
        d.agent("intent.propose", name, said).await;
        d.until("Confirm the type of this intent").await;
        d.has("It is new behavior");
        d.pages("intent-triage").await;
        d.press("Enter").await;
        d.has("Intent type");
        d.pages("intent-triage-form").await;
        d.press("Ctrl+s").await;
        d.has("Triage done: Feature");

        d.agent("intent.next", name, json!({})).await;
        let q = |text: &str| json!({ "text": text, "recommended": "By month", "options": ["By month", "By week"], "why": "It is how it is paid" });
        let asked = json!({ "questions": [q("How is it grouped?"), q("What comes first?"), q("Is it printed?")] });
        d.agent("interview.ask", name, asked).await;
        d.until("Interview questions (3)").await;
        d.pages("intent-questions").await;
        d.press("Enter").await;
        d.has("1/3");
        d.has("By month  recommended · It is how it is paid");
        d.pages("quiz").await;
        d.press("Down Enter").await; // by week
        d.has("2/3");
        d.press("Down Down Enter").await; // the user's own words
        d.write("The newest").await;
        d.press("Ctrl+s").await;
        d.has("3/3");
        d.press("Tab").await;
        d.has("Send 2 of 3");
        d.pages("quiz-end").await;
        // what was picked is not lost by a key
        d.press("Esc Enter Tab Tab Tab").await;
        d.press("Enter").await;
        let got = d.user("intent.get", name, json!({})).await;
        let of = |n: usize| got["rounds"][0]["questions"][n].clone();
        assert_eq!(
            (&of(0)["answer"], &of(1)["answer"]),
            (&json!("By week"), &json!("The newest"))
        );
        assert_eq!(of(2)["state"], "open");
        d.user("intent.answer", name, json!({ "all_recommended": true })).await;
        d.agent(
            "interview.fact",
            name,
            json!({ "facts": [{ "text": "There is one page", "source": "old.test.sh:1" }] }),
        )
        .await;
        d.agent("interview.close", name, json!({})).await;
        d.agent("intent.next", name, json!({})).await;
        let doc = json!({ "document": "requirements", "text": REQUIREMENTS, "base": 0 });
        d.agent("intent.submit", name, doc).await;
        d.until("Read and decide").await;
        d.pages("intent-document").await;
        d.press("Enter").await;
        d.has("Added up by hand today");
        d.pages("document").await;

        // changes asked for, and the version that answers them
        d.press("c").await;
        d.write("Say the currency").await;
        d.press("Ctrl+s").await;
        d.has("Changes asked for");
        d.agent("intent.next", name, json!({})).await;
        let text = REQUIREMENTS.replace("In one currency", "In euros");
        let doc = json!({ "document": "requirements", "text": text, "base": 1, "note": "The currency is said" });
        d.agent("intent.submit", name, doc).await;
        d.until("The currency is said").await;
        d.has("Say the currency");
        d.has("+ - **A1** · In euros.");
        d.has("- - **A1** · In one currency.");
        d.pages("document-changes").await;
        // by the user's own hand
        d.press("e").await;
        d.has("Edit the text");
        d.pages("document-edit").await;
        d.press("Ctrl+End").await;
        d.write("- **A2** · Only this year.").await;
        d.press("Ctrl+s").await;
        d.has("New version saved");
        d.until("Version 3").await;
        d.press("End").await;
        d.has("Only this year");
        // one key does not approve
        d.press("a").await;
        d.has("Approve version 3 of the requirements");
        assert_eq!(d.stage_of(name).await.2, "prd");
        d.press("Enter").await;
        d.has("Requirements approved");
        d.press("Esc").await;
        d.has("How much do you want to take part");
        d.pages("intent-level").await;
        d.press("Down Enter").await;
        let v = d.user("intent.get", name, json!({})).await;
        assert_eq!(v["intent"]["participation"], "impact");
        assert!(!d.called().contains("claude"), "{}", d.called());

        // the activity says it in words
        d.press("2").await;
        d.click("Finannze").await;
        d.has("Approved version 3 of the requirements of “The month”");
        for size in [(80, 24), (60, 18)] {
            d.size(size.0, size.1).await;
            d.press("4 Enter").await;
            d.pages("intent").await;
        }
    });
}

#[test]
fn a_task_becomes_an_intent() {
    with(|| async {
        let mut d = Demo::factory(80, 24).await;
        d.fill().await;
        let made = d
            .call("task.create", json!({ "project": P, "title": "Close the month" }))
            .await;
        d.press("3").await;
        d.until("Close the month").await;
        d.app.cx.go(super::super::Target::Task(
            P.into(),
            made["id"].as_str().unwrap().into(),
        ));
        d.app.look();
        d.rest().await;
        d.press("i").await;
        d.has("Close the month");
        d.pages("task-intent").await;
        d.press("Tab Tab").await;
        while !d.shows().contains("‹ Only create ›") {
            d.press("Right").await;
        }
        d.press("Ctrl+s").await;
        d.has("Intent 0001 created");
        let all = d.call("intent.list", json!({ "project": P })).await;
        assert!(all.to_string().contains("Close the month"), "{all}");
    });
}

#[test]
fn a_canceled_one_is_hidden_and_comes_back() {
    with(|| async {
        let mut d = Demo::factory(120, 40).await;
        let name = d.intent(json!({ "title": "To cancel" })).await;
        d.go(&name).await;
        d.press("Esc x").await;
        d.has("Cancel intent");
        d.press("Enter").await;
        d.has("Intent 0001 canceled");
        d.press("u").await;
        assert_eq!(
            d.user("intent.get", &name, json!({})).await["intent"]["status"],
            "active"
        );
        d.press("D").await;
        d.has("Cancel it first");
        d.press("x Enter").await;
        d.intent(json!({ "title": "Another one" })).await;
        d.until("Another one").await;
        d.press("Down Up Down").await;
        d.has("1 canceled");
        d.has_not("To cancel");
        d.press("v").await;
        d.has("To cancel");
        d.go(&name).await;
        d.press("D").await;
        d.has("Deleted “0001 To cancel”");
        d.press("u").await;
        assert_eq!(
            d.user("intent.get", &name, json!({})).await["intent"]["status"],
            "canceled"
        );
    });
}

#[test]
fn a_list_becomes_several_intents() {
    with(|| async {
        let mut d = Demo::factory(120, 40).await;
        let name = d.intent(json!({ "title": "Too large" })).await;
        d.agent("intent.next", &name, json!({})).await;
        let said = json!({ "profile": "feature", "type": "feat", "title": "Too large", "reason": "Two things", "large": true });
        d.agent("intent.propose", &name, said).await;
        d.go(&name).await;
        d.has("Too large for a single intent");
        d.press("Enter").await;
        d.agent("intent.next", &name, json!({})).await;
        let item = |k: &str, on: &[&str]| {
            json!({ "key": k, "title": format!("Part {k}"), "description": "What it does", "profile": "feature",
            "type": "feat", "reason": "It stands alone", "depends_on": on })
        };
        let list = json!({ "overview": "The whole.", "items": [item("a", &[]), item("b", &["a"]), item("c", &["b"])] });
        d.agent("intent.divide", &name, list).await;
        d.until("Adjust and confirm").await;
        d.pages("split").await;
        d.press("Enter").await;
        d.has("depends on Part a");
        d.pages("split-editor").await;
        // the middle one goes: the last one depends on the first
        d.press("Down D").await;
        d.has("depends on Part a");
        d.has_not("Part b");
        d.press("u").await;
        d.has("Part b");
        d.press("D").await;
        d.has_not("Part b");
        d.has("Part c");
        d.press("e Ctrl+s").await;
        d.press("Ctrl+s").await;
        d.has("Intents created: 2");
        d.has("0 of 2 done");
        d.pages("divided").await;
        let v = d.user("intent.get", &name, json!({})).await;
        assert_eq!(v["children"].as_array().unwrap().len(), 2);
        let titles: Vec<_> = v["children"].as_array().unwrap().iter().map(|c| &c["title"]).collect();
        assert_eq!(titles, ["Part a", "Part c"]);
        assert_eq!(v["children"][1]["dependsOn"][0]["id"], v["children"][0]["id"]);
    });
}

#[test]
fn the_conversation_is_followed_and_stopped() {
    with(|| async {
        let mut d = Demo::factory(120, 40).await;
        let name = d.intent(json!({ "title": "To talk" })).await;
        d.go(&name).await;
        d.hold(true);
        d.press("Enter").await;
        d.has("Choose an agent");
        d.pages("agents").await;
        d.click("Claude Code").await;
        d.until("is working on this").await;
        d.pages("intent-working").await;
        d.press("t").await;
        d.until("Reading what there is").await;
        d.pages("talk-running").await;
        d.press("s").await;
        d.until("You stopped it here").await;
        d.hold(false);
        d.press("Enter").await;
        d.write("Go by month").await;
        d.press("Ctrl+s").await;
        d.until("All done.").await;
        d.has("Go by month");
        d.has("forge continue 0001 --project finannze --agent claude-code");
        d.pages("talk").await;
        assert!(d.called().contains("claude"));

        // on another screen nothing is followed, nor looked at
        d.press("Esc 2").await;
        d.rest().await;
        assert!(!d.driver.is_following());
        tokio::time::sleep(Duration::from_millis(5100)).await;
        d.app.look();
        assert!(d.app.next_look().is_none());
    });
}

#[test]
fn the_construction_goes_to_the_main_branch() {
    with(|| async {
        let mut d = Demo::factory(120, 40).await;
        let name = d.planned().await;
        d.go(&name).await;
        d.has("Read and decide");
        d.press("Enter").await;
        d.has("The sum shows");
        d.pages("plan").await;
        d.press("e").await;
        d.has("Prepares the others");
        d.pages("plan-editor").await;
        d.press("Esc a Enter").await;
        d.has("Work plan approved");
        d.press("Esc").await;
        d.has("Build the work plan");
        d.press("Enter").await;
        d.has("Start the construction");
        d.pages("build-start").await;
        // the commands, and each unit waiting for the user
        d.click("Change the commands").await;
        d.press("Tab").await;
        d.press("Ctrl+u").await;
        d.write("for t in *.test.sh; do sh ./$t || exit 1; done").await;
        d.press("Ctrl+s").await;
        d.has("for t in *.test.sh");
        d.click("Go on by itself").await;
        d.has("Wait for my approval");
        d.hold(true);
        d.click("› Start the construction").await;
        d.until("Implementation agent").await;
        d.until("Reading what there is").await;
        d.has("Building");
        d.pages("build-running").await;
        assert!(d.app.next_look().is_some());
        for (w, h) in [(80, 24), (60, 18)] {
            d.size(w, h).await;
            d.pages("build-running").await;
            d.press("Enter").await;
            d.pages("build-unit").await;
            d.press("Esc").await;
        }
        d.size(120, 40).await;
        // what is stopped goes on from there
        d.press("s").await;
        d.until("Construction stopped").await;
        d.hold(false);
        d.press("g").await;
        d.until("This work unit is ready for you to read").await;
        d.pages("build-read").await;
        // it can wait for hours: nothing is looked at meanwhile
        tokio::time::sleep(Duration::from_millis(5100)).await;
        d.app.look();
        d.rest().await;
        assert!(d.app.next_look().is_none());
        // everything in it is reached with the keys
        d.press("Enter").await;
        d.has("Work unit 1 of 2");
        for _ in 0..60 {
            d.press("Down").await;
        }
        d.has("── Integration");
        for _ in 0..60 {
            d.press("Up").await;
        }
        d.press("Esc").await;
        d.press("d").await;
        d.has("+base");
        d.pages("build-diff").await;
        d.press("Esc").await;
        d.click("› Approve").await;
        d.press("Enter").await;
        d.until("Work unit 2 of 2").await;
        d.until("› Approve").await;
        d.pages("build-second").await;
        d.click("› Ask for changes").await;
        d.write("Say it louder").await;
        d.press("Ctrl+s").await;
        tokio::time::sleep(Duration::from_millis(4000)).await;
        d.rest().await;
        d.until("14 agent runs").await;
        d.until("› Approve").await;
        d.click("› Approve").await;
        d.press("Enter").await;
        d.until("› Answer criterion by criterion").await;
        d.pages("closing").await;
        // the choice may still be on what was there before
        d.click("› Answer criterion by criterion").await;
        d.has("C1 It shows.");
        d.pages("evaluate").await;
        d.press("Enter").await;
        d.has("C2 A month with none says so.");
        d.press("Enter Enter").await;
        d.until("Take it to the main branch").await;
        d.pages("merge").await;
        d.click("› Merge").await;
        assert!(
            !d.code.path().join("sum.txt").exists(),
            "merged before the user confirmed"
        );
        d.press("Enter").await;
        d.until("finannze is in the branch main").await;
        d.pages("closed").await;
        assert!(d.code.path().join("sum.txt").exists());
        let v = d.user("intent.get", &name, json!({})).await;
        assert_eq!(v["intent"]["construction"]["done"], 2);
        // nothing is asked for any more
        d.rest().await;
        tokio::time::sleep(Duration::from_millis(5100)).await;
        d.app.look();
        d.rest().await;
        assert!(d.app.next_look().is_none());
        d.press("Esc").await;
        d.pages("intent-closed").await;
    });
}

/// What opens over the screen takes its words when it opens: seen from the start in the other language.
#[test]
fn the_dialogs_are_in_the_language_of_the_user() {
    with(|| async {
        let mut d = Demo::factory(60, 18).await;
        lang::choose(Lang::Pt);
        let first = "0001-see-the-month";
        d.intent(json!({ "title": "See the month" })).await;
        d.agent("intent.next", first, json!({})).await;
        let said =
            json!({ "profile": "feature", "type": "feat", "title": "The month", "reason": "It is new behavior" });
        d.agent("intent.propose", first, said).await;
        let second = d
            .intent(json!({ "title": "Questions", "profile": "feature", "type": "feat" }))
            .await;
        d.agent("intent.next", &second, json!({})).await;
        let q = json!({ "text": "How is it grouped?", "recommended": "By month", "options": ["By month", "By week"] });
        d.agent("interview.ask", &second, json!({ "questions": [q] })).await;
        let third = d
            .intent(json!({ "title": "To read", "profile": "feature", "type": "feat" }))
            .await;
        d.agent("intent.next", &third, json!({})).await;
        d.agent("interview.close", &third, json!({})).await;
        d.agent("intent.next", &third, json!({})).await;
        let doc = json!({ "document": "requirements", "text": REQUIREMENTS, "base": 0 });
        d.agent("intent.submit", &third, doc).await;
        let fourth = d.intent(json!({ "title": "Not started" })).await;
        let fifth = d.planned().await;
        d.user("intent.decide", &fifth, json!({ "what": "plan", "version": 1 }))
            .await;
        for (w, h) in [(60, 18), (80, 24)] {
            d.size(w, h).await;
            for (name, on, keys) in [
                ("new", first, "Esc n"),
                ("triage", first, "Enter"),
                ("cancel", first, "x"),
                ("quiz", &second, "Enter"),
                ("quiz-end", &second, "Enter Enter"),
                ("ask", &third, "Enter c"),
                ("edit", &third, "Enter e"),
                ("approve", &third, "Enter a"),
                ("agents", &fourth, "Enter"),
                ("write", &fourth, "t Enter"),
                ("start", &fifth, "Enter"),
                ("help", &fifth, "Enter ?"),
            ] {
                d.go(on).await;
                d.press(keys).await;
                d.dump(&format!("p-{name}"));
                for english in ["the ", "Cancel ", "Approve", "Choose", "Edit ", "Send ", "Write"] {
                    let shown = d
                        .shows()
                        .replace("See the month", "")
                        .replace("The month", "")
                        .replace("See the", "");
                    assert!(
                        !shown.contains(english) || name == "edit",
                        "{name}: “{english}” in:\n{shown}"
                    );
                }
                while !d.app.layers.is_empty() {
                    d.press("Esc").await;
                    if d.shows().contains("não foi salvo") {
                        d.press("Down Enter").await;
                    }
                }
            }
        }
    });
}
