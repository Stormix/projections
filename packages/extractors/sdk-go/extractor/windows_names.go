package extractor

// Which paths Windows can't create: the runner skips them there, and so does reading a Git tree.

import (
	"slices"
	"strings"
)

// windowsReserved are the device names Windows reserves, whatever their extension; windowsNumbered take a port's digit.
var (
	windowsReserved = []string{"CON", "PRN", "AUX", "NUL"}
	windowsNumbered = []string{"COM", "LPT"}
	windowsPorts    = []string{"1", "2", "3", "4", "5", "6", "7", "8", "9", "\u00b9", "\u00b2", "\u00b3"}
)

// windowsForbidden are the characters Windows doesn't allow in a file's name.
const windowsForbidden = `<>:"|?*\`

// windowsCantName is whether Windows can't create the file name: a character it doesn't allow, a trailing dot or space,
// or a reserved device name in one of its segments. The runner skips such paths there, and so does reading a Git tree.
func windowsCantName(name string) bool {
	for _, segment := range strings.Split(name, "/") {
		for _, character := range segment {
			if strings.ContainsRune(windowsForbidden, character) || character < ' ' {
				return true
			}
		}
		if strings.HasSuffix(segment, ".") || strings.HasSuffix(segment, " ") {
			return true
		}
		stem := strings.ToUpper(strings.TrimRight(strings.SplitN(segment, ".", 2)[0], " "))
		if slices.Contains(windowsReserved, stem) {
			return true
		}
		for _, prefix := range windowsNumbered {
			if rest, ok := strings.CutPrefix(stem, prefix); ok && slices.Contains(windowsPorts, rest) {
				return true
			}
		}
	}
	return false
}
