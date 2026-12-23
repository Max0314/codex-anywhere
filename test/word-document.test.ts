import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MessageMarkdown } from '../web/src/message-markdown.js';
import { zipSync, strToU8 } from 'fflate';
import { conversationFiles, officeOutputPath } from '../web/src/conversation-files.js';
import { wordXml } from '../web/src/word-document.js';
import { wordFileType, localFilePathFromHref } from '../web/src/file-utils.js';

test('Word links preserve encoded paths and expose the correct type for system save', () => {
  assert.equal(localFilePathFromHref('/D:/work/%E6%96%87%E4%BB%B6%20%231.DOCX'), 'D:\\work\\文件 #1.DOCX');
  assert.match(wordFileType('文档.DOCX')!, /wordprocessingml/);
  assert.equal(wordFileType('report.doc'), 'application/msword');
  assert.equal(wordFileType('report.docx.exe'), undefined);
});
test('Word preview only extracts the bounded main story, ignoring macros and external parts', () => {
  const xml = '<document>正文</document>';
  assert.equal(wordXml(zipSync({'word/document.xml':strToU8(xml), 'word/vbaProject.bin':new Uint8Array(100),
    'word/_rels/document.xml.rels':strToU8('https://example.invalid/')})), xml);
  for (const data of [
    zipSync({'word/document.xml':strToU8('<!DOCTYPE x><x/>')}),
    zipSync({'word/document.xml':new Uint8Array(6 * 1024 * 1024 + 1)}),
    zipSync({'word/header.xml':strToU8(xml)}),
    strToU8('invalid')
  ]) assert.throws(() => wordXml(data));
});

test('explicit Word output paths are available without guessing files or executing commands', () => {
  const path = 'D:\\项目\\交付 #1.docx';
  assert.equal(officeOutputPath(path),path);
  const markup = renderToStaticMarkup(createElement(MessageMarkdown, {
    text:'结果 `'+path+'`', threadReferences:true, onDownloadFile:()=>assert.fail('unexpected eager download'),
  }));
  assert.match(markup, /class="message-attachment"/);
  assert.equal(localFilePathFromHref(markup.match(/href="([^"]+)"/)?.[1]),path);
  assert.equal(officeOutputPath('run ' + path),undefined);
  assert.equal(officeOutputPath('relative.docx'),undefined);
  assert.equal(officeOutputPath('https://example.org/test.docx'),undefined);
  assert.deepEqual(conversationFiles([{id:'1',kind:'assistant',text:'结果 `'+path+'`'}]),[{path,name:'交付 #1.docx'}]);
});
