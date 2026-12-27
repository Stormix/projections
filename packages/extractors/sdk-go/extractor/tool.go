package extractor

// The SDK's tool runner: a program run from an argument list, never through a shell
// (.decisions/0033-no-shell-string-parsing.md), with the base environment and the variables the definition grants, its
// stdout bounded and the end of its stderr kept, as every SDK runs a tool.

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
)

// baseVariables are the variables every tool's base environment copies from the extractor's environment when it has
// them: the search path, the Windows directory, the temporary directory the runner gives the extractor, the toolchain
// caches the runner gives every extractor (Go's build and module caches, Cargo's target directory, and the list of
// those it set), and on Windows the machine's locations and settings the runner gives every extractor and the empty
// stand-ins for the user's data folders it gives one unless the definition grants the real ones; and, offline, the
// ecosystems' offline variables the runner sets.
var baseVariables = []string{
	"PATH", "SystemRoot", "TMPDIR", "TMP", "TEMP", "GOCACHE", "GOMODCACHE", "CARGO_TARGET_DIR",
	"PROJECTIONS_TOOLCHAIN_CACHES", "SystemDrive", "windir", "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432",
	"CommonProgramFiles", "CommonProgramFiles(x86)", "CommonProgramW6432", "ProgramData", "ALLUSERSPROFILE",
	"PROCESSOR_ARCHITECTURE", "PROCESSOR_ARCHITEW6432", "PATHEXT", "ComSpec", "NUMBER_OF_PROCESSORS", "OS", "APPDATA",
	"LOCALAPPDATA",
	// Set only offline (--offline), by the runner, so the tools an extractor runs download nothing where they can help it.
	"CARGO_NET_OFFLINE", "GOPROXY", "GONOPROXY", "npm_config_offline", "YARN_ENABLE_OFFLINE_MODE",
	"COREPACK_ENABLE_NETWORK", "PIP_NO_INDEX", "UV_OFFLINE", "COMPOSER_DISABLE_NETWORK", "MAVEN_ARGS", "GIT_NO_LAZY_FETCH",
}

// ToolCommand is a tool to run with [Request.Run], without a shell.
type ToolCommand struct {
	// Tool is the program: a path, or a name found on PATH.
	Tool string
	// Args are its arguments, each passed as it is.
	Args []string
	// Purpose is what the extractor is doing by running it, in your words: when it fails, the failure's summary leads
	// with it, whichever [Summaries] the extractor chose ("Building the application" gives "Building the application
	// failed: npm exited with exit code 1"). The summary is shared beyond the run's log: you are responsible for it
	// holding no tool output and no secret. It is said on one line, its whitespace runs made single spaces; a blank one
	// is none.
	Purpose string
	// Dir is the directory it runs in: the project's directory ([Request.Root]) when empty.
	Dir string
	// Stdin is what it reads on stdin; nothing when nil.
	Stdin []byte
	// Env is its own environment variables, set over the base environment and the definition's grants.
	Env map[string]string
	// MaxStdout is the most it may write to stdout, in bytes: [Request.MaxToolOutput] when 0, and never more.
	MaxStdout int
	// SkipTrustCheck runs it in an untrusted run too: only for a tool that runs no repository code.
	SkipTrustCheck bool
}

// ToolOutput is what a tool wrote, when it ran to a usable result.
type ToolOutput struct {
	// Stdout is its stdout, as UTF-8.
	Stdout string
	// Stderr is the end of its stderr: its last [MaxStderr] bytes, from the start of a line, after a note when it wrote
	// more.
	Stderr string
}

// RequireTrust fails unless the run is trusted (--trust): call it immediately before running ecosystem tools or
// repository code. [Request.Run] calls it unless told the tool runs no repository code.
func (r *Request) RequireTrust() error {
	if r.Trusted() {
		return nil
	}
	id, _ := r.Definition()["id"].(string)
	if id == "" {
		id = "Extractor"
	}
	return fmt.Errorf("%s executes ecosystem tools or repository code; review it and pass --trust.", id)
}

// execution is the definition's execution settings, never nil.
func (r *Request) execution() map[string]any {
	if settings, ok := r.Definition()["execution"].(map[string]any); ok {
		return settings
	}
	return map[string]any{}
}

// MaxToolOutput is the most a tool may write to stdout: what the extractor itself may write, the definition's
// execution.maxOutputBytes ([DefaultStdout] unless it says otherwise, never more than [MaxStdout]).
func (r *Request) MaxToolOutput() int {
	number, ok := r.execution()["maxOutputBytes"].(json.Number)
	if !ok {
		return DefaultStdout
	}
	bytes, err := number.Int64()
	if err != nil {
		return DefaultStdout
	}
	return int(max(1, min(bytes, MaxStdout)))
}

// GrantedVariables is the names of the environment variables the definition grants its tools
// (execution.environment).
func (r *Request) GrantedVariables() ([]string, error) {
	granted, present := r.execution()["environment"]
	if !present {
		return nil, nil
	}
	names, ok := granted.([]any)
	var variables []string
	for _, name := range names {
		text, isText := name.(string)
		ok = ok && isText
		variables = append(variables, text)
	}
	if !ok {
		return nil, errors.New("The definition's execution.environment must be an array of variable names")
	}
	return variables, nil
}

// ToolEnvironment is the environment a tool runs with: the base one (a UTF-8 locale, UTC, and PATH, SystemRoot, the
// temporary directory and toolchain caches the runner gives the extractor, and on Windows its machine locations and
// user folder stand-ins) plus each of names this process has, all with this process's values.
func ToolEnvironment(names []string) map[string]string {
	environment := map[string]string{"LANG": "C.UTF-8", "LC_ALL": "C.UTF-8", "TZ": "UTC"}
	for _, name := range append(append([]string{}, baseVariables...), names...) {
		if value, ok := os.LookupEnv(name); ok {
			environment[name] = value
		}
	}
	return environment
}

// Run runs command's tool with its arguments, each passed as it is, never through a shell, and waits for it: after
// checking trust (unless SkipTrustCheck), in the project's directory unless Dir names another, with [ToolEnvironment]
// of the definition's grants and its own Env over them, and stdout bounded by [Request.MaxToolOutput]. When it fails
// the error is a [*ToolError], which a failure's summary says only in the SDK's words, led by its Purpose.
func (r *Request) Run(command ToolCommand) (ToolOutput, error) {
	if !command.SkipTrustCheck {
		if err := r.RequireTrust(); err != nil {
			return ToolOutput{}, err
		}
	}
	granted, err := r.GrantedVariables()
	if err != nil {
		return ToolOutput{}, err
	}
	environment := ToolEnvironment(granted)
	for name, value := range command.Env {
		environment[name] = value
	}
	limit, extraction := r.MaxToolOutput(), 0
	// The command's own cap, when it is lower than the extraction's and so the limit the tool is held to.
	if command.MaxStdout > 0 && command.MaxStdout < limit {
		limit, extraction = command.MaxStdout, limit
	}
	if command.Dir == "" {
		if command.Dir, err = r.Root(); err != nil {
			return ToolOutput{}, err
		}
	}
	return runTool(command, environment, limit, extraction)
}

// oneLine is purpose on one line, its whitespace runs made single spaces.
func oneLine(purpose string) string {
	return strings.Join(strings.Fields(purpose), " ")
}
