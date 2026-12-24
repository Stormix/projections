package extractor

import (
	"fmt"
	"runtime"
	"strings"
)

// batchSyntax is what cmd.exe reads as syntax in a batch file's arguments.
const batchSyntax = "\"%&|<>^!\r\n"

// checkWindowsBatchArguments applies the batch-file rule only on Windows.
func checkWindowsBatchArguments(program string, args []string) error {
	if runtime.GOOS != "windows" {
		return nil
	}
	return checkBatchArguments(program, args)
}

// checkBatchArguments refuses arguments a resolved Windows batch file could not receive literally, without quoting
// their contents.
func checkBatchArguments(program string, args []string) error {
	name := strings.ToLower(program)
	if !strings.HasSuffix(name, ".cmd") && !strings.HasSuffix(name, ".bat") {
		return nil
	}
	for index, argument := range args {
		if strings.ContainsAny(argument, batchSyntax) {
			return fmt.Errorf("Argument %d of a batch file holds a character cmd.exe reads as syntax (\" %% & | < > ^ ! or a line break), which no argument list can pass to it as given: run cmd.exe itself with the command line you mean, or a program rather than a batch file", index+1)
		}
	}
	return nil
}
