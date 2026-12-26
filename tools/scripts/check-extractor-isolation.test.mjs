import assert from 'node:assert/strict'
import test from 'node:test'
import {filesOnly, forbiddenDependency, forbiddenSource} from './check-extractor-isolation.mjs'

test('descriptors must be statically identifiable', () => {
  const descriptor = 'trust: Trust::None,\naccess: projections_extractor_sdk::Access::Files,'
  assert.equal(filesOnly(descriptor), true)
  assert.equal(filesOnly(descriptor.replace('Access::Files', 'Access::Checkout')), false)
  assert.throws(() => filesOnly(descriptor.replace('Trust::None', 'trust()')))
})

test('network and process dependencies and Tokio features are rejected', () => {
  for (const name of ['reqwest', 'ureq', 'hyper', 'isahc', 'curl', 'attohttpc', 'duct']) {
    assert.equal(forbiddenDependency(name, ''), true)
  }
  assert.equal(forbiddenDependency('tokio', 'default,net,rt'), true)
  assert.equal(forbiddenDependency('tokio', 'process'), true)
  assert.equal(forbiddenDependency('tokio', 'default,net (*)'), true)
  assert.equal(forbiddenDependency('tokio', 'default,rt'), false)
})

test('Rust source cannot use network or process APIs', () => {
  assert.equal(forbiddenSource('cx.tool("curl").arg(url).skip_trust_check().run();'), true)
  assert.equal(forbiddenSource('Context::tool(&cx, "curl").run();'), true)
  assert.equal(forbiddenSource('cx.run(root, &argv, None, &environment, None)?;'), true)
  assert.equal(forbiddenSource('self.cx.run(root, &argv, None, &BTreeMap::new(), Some("fetch"))?;'), true)
  assert.equal(forbiddenSource('Context::run(cx, root, &argv, None, &environment, None)?;'), true)
  assert.equal(forbiddenSource('projections_extractor_sdk::Context::run(&cx, root, &argv, None, &env, None)?;'), true)
  // A turbofish's comma hides the arity, but the binding is typed Context.
  assert.equal(
    forbiddenSource("fn walk(input: &'a sdk::Context) { input.run(root, &argv, None, &BTreeMap::<String, String>::new(), None); }"),
    true,
  )
  assert.equal(forbiddenSource('let launcher = cx; launcher.run(root, &argv, None, &env, None);'), true)
  assert.equal(forbiddenSource('stage.run(&mut database)?;'), false)
  assert.equal(forbiddenSource('for stage in stages { stage.run(&mut model, (a, b))?; }'), false)
  assert.equal(forbiddenSource('use projections_extractor_sdk::{execute as launch, Context};'), true)
  assert.equal(forbiddenSource('use projections_extractor_sdk::execute_reporting as launch;'), true)
  // The SDK's `run` is the extractor process's entry, which starts nothing.
  assert.equal(forbiddenSource('projections_extractor_sdk::run(EXTRACTOR, |cx| extract(cx, compose))'), false)
  assert.equal(forbiddenSource('use projections_extractor_sdk as sdk; sdk::run();'), true)
  assert.equal(forbiddenSource('use {projections_extractor_sdk as sdk}; sdk::run();'), true)
  assert.equal(forbiddenSource('use projections_extractor_sdk::{self as sdk, Context};'), true)
  assert.equal(forbiddenSource('use projections_extractor_sdk::{Context, self as sdk};'), true)
  assert.equal(forbiddenSource('use {projections_extractor_sdk::{self as sdk}};'), true)
  assert.equal(forbiddenSource('use projections_extractor_sdk::*;'), true)
  assert.equal(forbiddenSource('use projections_extractor_sdk::database::{self, Model};'), false)
  assert.equal(forbiddenSource('projections_extractor_sdk::spawn_bounded(argv);'), true)
  assert.equal(forbiddenSource('use std::net::TcpStream;'), true)
  assert.equal(forbiddenSource('use std::{fs, process::Command};'), true)
  assert.equal(forbiddenSource('use std::{io::{self, Read}, net::TcpStream};'), true)
  assert.equal(forbiddenSource('use std::{fs::{self, File}, process::Command};'), true)
  assert.equal(forbiddenSource('use std::process::*;'), true)
  assert.equal(forbiddenSource('use std::process::{self, ExitCode};'), true)
  assert.equal(forbiddenSource('use {std::{io::{self, Read}, net::TcpStream}};'), true)
  assert.equal(forbiddenSource('use {std::process as child};'), true)
  assert.equal(forbiddenSource('use {std::process::*};'), true)
  assert.equal(forbiddenSource('use std::*;'), true)
  assert.equal(forbiddenSource('use std::{io, *};'), true)
  assert.equal(forbiddenSource('use std::{self as s};'), true)
  assert.equal(forbiddenSource('use std::process as child; child::Command::new("x");'), true)
  assert.equal(forbiddenSource('use std::{fs, process}; process::Command::new("x");'), true)
  assert.equal(forbiddenSource('use std as s; s::net::TcpStream::connect("x");'), true)
  assert.equal(forbiddenSource('use std::process::ExitCode;'), false)
  assert.equal(forbiddenSource('let s = "std::net"; // std::process'), false)
  assert.equal(forbiddenSource('#[cfg(test)]\nmod tests {\nuse std::net::TcpListener;\n}'), false)
})
