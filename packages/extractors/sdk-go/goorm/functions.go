package goorm

// The functions, methods, struct fields and local types a file declares, as the proof reads them.

// declaredFunction reads the function declared from the token after `func` at at, whose own scope is scope, into
// file: its receiver's name, what it returns (a function's by its name, a method's by its receiver's type and name),
// and whether it's a RegisterModel function.
func declaredFunction(tokens []token, at, scope int, file *File) {
	open, ok := tokenAt(tokens, at)
	method := ok && open.is('(')
	nameAt := at
	if method {
		nameAt = closing(tokens, at)
	}
	declared, ok := tokenAt(tokens, nameAt)
	if !ok || declared.ident() == "" || !isCall(tokens, nameAt) {
		return
	}
	name := declared.ident()
	receiverName, receiverType, hasReceiver := "", "", false
	if method {
		receiverName, receiverType, hasReceiver = methodReceiver(span(tokens, at+1, nameAt-1))
	}
	if hasReceiver && receiverName != "" {
		file.bindings = append(file.bindings, binding{scope: scope, name: receiverName, kind: boundTyped,
			declared: goType{name: receiverType}, position: at})
	}
	file.declaresRegistry = file.declaresRegistry || (!method && name == registry)
	returned, ok := result(tokens, closing(tokens, nameAt+1), file.Imports)
	if !ok {
		return
	}
	if hasReceiver {
		file.methods[[2]string{receiverType, name}] = returned
	} else {
		file.functions[name] = returned
	}
}

// methodReceiver is a method receiver's tokens' name, if it has one, and its type's name (`s *Store`, `*Store`,
// `s Store[T]`), and whether they name one.
func methodReceiver(tokens []token) (name, typeName string, ok bool) {
	var idents []string
	for _, current := range tokens {
		if current.is('[') {
			break
		}
		if current.ident() != "" {
			idents = append(idents, current.ident())
		}
	}
	switch len(idents) {
	case 0:
		return "", "", false
	case 1:
		return "", idents[0], true
	default:
		return idents[0], idents[1], true
	}
}

// structFields reads the types of file's struct fields into its fields, an embedded field by its type's name, and the
// ORM types a struct embeds into its embeds: those of the package's structs, not of the local ones (by their index) a
// function declares, which may share a package type's name.
func structFields(file *File, local map[int]localType) {
	for index, declared := range file.Structs {
		if _, ok := local[index]; ok {
			continue
		}
		for _, field := range declared.Fields {
			typeName, written, ok := fieldType(field.Type, file.Imports)
			if !ok {
				continue
			}
			if len(field.Names) == 0 {
				if written.isORM {
					file.embeds[declared.Name] = written.orm
				}
				file.fields[[2]string{declared.Name, typeName}] = written
				continue
			}
			for _, name := range field.Names {
				file.fields[[2]string{declared.Name, name}] = written
			}
		}
	}
}

// hideLocalTypes makes each name bound in file with a struct type a function declares (the local ones, by their
// index, with the block each is in and where it's declared) opaque in that block from there on: the package's fields
// are another type's, which it may share a name with.
func hideLocalTypes(file *File, local map[int]localType) {
	for index := range file.bindings {
		bound := &file.bindings[index]
		if bound.kind != boundTyped || bound.declared.isORM || bound.declared.path != "" {
			continue
		}
		for structIndex, declared := range local {
			if file.Structs[structIndex].Name == bound.declared.name && bound.position > declared.position &&
				within(file.blocks, bound.scope, declared.block) {
				bound.kind = boundOpaque
				break
			}
		}
	}
}

// within is whether scope is the block block or one within it.
func within(blocks []int, scope, block int) bool {
	for current := scope; current != packageScope; {
		if current == block {
			return true
		}
		if current < 0 || current >= len(blocks) {
			return false
		}
		current = blocks[current]
	}
	return false
}
