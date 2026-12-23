import test from 'node:test';
import assert from 'node:assert/strict';
import { DOMParser } from 'linkedom';
import { strToU8, zipSync } from 'fflate';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { openPresentation } from '../web/src/presentation-document.js';
import { fitted, slideView, swipeStep, visiblePages } from '../web/src/presentation-gestures.js';
import { attachmentFileType, presentationFileType, localFilePathFromHref } from '../web/src/file-utils.js';
import { officeOutputPath, conversationFiles } from '../web/src/conversation-files.js';
import { MessageMarkdown } from '../web/src/message-markdown.js';

test('slide navigation tolerates small vertical drift without treating reading or taps as swipes', () => {
  assert.equal(swipeStep(-75, 29, 390), 1);
  assert.equal(swipeStep(55, -12, 320), -1);
  assert.equal(swipeStep(12, 4, 320), 0);
  assert.equal(swipeStep(70, 62, 390), 0);
  assert.equal(swipeStep(-82, 35, 1024), 1);
});

test('pinch keeps the focal point stable and pan stays within visible slide edges', () => {
  const paper = {width:360, height:200}, frame = {width:360, height:360};
  const at = {x:80,y:10};
  const zoomed = slideView(fitted,at,at,2,paper,frame);
  assert.deepEqual(zoomed, {x:-80, y:-10, zoom:2});
  assert.deepEqual(slideView(zoomed,at,{x:500,y:-400},1,paper,frame),{x:180,y:-20,zoom:2});
  assert.deepEqual(slideView(zoomed,at,at,.4,paper,frame),fitted);
  assert.equal(slideView(fitted,at,at,30,paper,frame).zoom,5);
});

test('thumbnail rail mounts only visible slides, including a partial last tile and overscroll', () => {
  assert.deepEqual(visiblePages(-10,390,2000),[0,1,2,3]);
  assert.deepEqual(visiblePages(40,390,2000),[0,1,2,3,4]);
  assert.deepEqual(visiblePages(1997*96,390,2000),[1997,1998,1999]);
  assert.deepEqual(visiblePages(40,0,2000),[]);
});

test('presentation paths route to a file card without automatic network reads', () => {
  for (const ext of ['PPT','pptx','PPTM','pps','ppsx','ppsm','odp']) {
    assert.ok(presentationFileType('demo.' + ext));
    assert.equal(attachmentFileType('demo.' + ext)?.kind, 'file');
  }
  for (const invalid of ['demo.pptx.exe','relative.ppt','https://example.org/x.pptx','run /tmp/file.pptx'])
    assert.equal(officeOutputPath(invalid), undefined);
  const name = '交付 #2.PPTX', path = 'D:\\work\\' + name;
  const text = '参考 ' + String.fromCharCode(96) + path + String.fromCharCode(96);
  const html = renderToStaticMarkup(createElement(MessageMarkdown, {
    text, threadReferences:true, onDownloadFile: () => assert.fail('unexpected read'),
  }));
  assert.match(html, /class="message-attachment"/);
  assert.equal(localFilePathFromHref(html.match(/href="([^"]+)"/)?.[1]),path);
  assert.deepEqual(conversationFiles([{ id:'one', kind:'assistant', text }]), [{ path, name }]);
});

function presentation(extra: Record<string, Uint8Array> = {}) {
  const xml = (content: string) => strToU8(content);
  const pic = (id: string) => '<p:pic><p:blipFill><a:blip r:embed="'+id+'"/></p:blipFill>' +
    '<p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="127000" cy="127000"/></a:xfrm></p:spPr></p:pic>';
  const slide = (title: string) => xml('<p:sld xmlns:p="p" xmlns:a="a" xmlns:r="r"><p:cSld><p:spTree>' +
    '<p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>' +
    '<p:txBody><a:p><a:r><a:t>'+title+'</a:t></a:r></a:p></p:txBody></p:sp>' +
    pic('embedded')+pic('ext')+pic('svg')+'</p:spTree></p:cSld></p:sld>');
  return zipSync({
    'ppt/presentation.xml':xml('<p:presentation xmlns:p="p" xmlns:r="r"><p:sldIdLst>' +
      '<p:sldId r:id="second"/><p:sldId r:id="first"/></p:sldIdLst></p:presentation>'),
    'ppt/_rels/presentation.xml.rels':xml('<Relationships>' +
      '<Relationship Id="first" Target="slides/slide1.xml"/><Relationship Id="second" Target="/ppt/slides/slide2.xml"/></Relationships>'),
    'ppt/slides/slide1.xml':slide('last'),
    'ppt/slides/slide2.xml':slide('封面 &lt;script&gt;'),
    'ppt/slides/_rels/slide2.xml.rels':xml('<Relationships>' +
      '<Relationship Id="layout" Target="../slideLayouts/slideLayout1.xml"/>' +
      '<Relationship Id="embedded" Target="../media/image1.png"/>' +
      '<Relationship Id="svg" Target="../media/x.svg"/>' +
      '<Relationship Id="ext" TargetMode="External" Target="../media/skipped.png"/></Relationships>'),
    'ppt/slideLayouts/slideLayout1.xml':xml('<p:sldLayout xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>' +
      '<p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>' +
      '<p:spPr><a:xfrm><a:off x="127000" y="0"/><a:ext cx="1270000" cy="508000"/></a:xfrm></p:spPr>' +
      '</p:sp></p:spTree></p:cSld></p:sldLayout>'),
    'ppt/media/image1.png':Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=','base64'),
    'ppt/media/skipped.png':xml('private'),
    'ppt/media/x.svg':xml('<svg><script>private</script></svg>'),
    'ppt/notesSlides/notesSlide2.xml':xml('private'),
    'ppt/vbaProject.bin':xml('private'),
    ...extra,
  });
}

test('presentation preview follows slide order and template positions, and ignores notes and active content', t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis,'DOMParser');
  Object.defineProperty(globalThis,'DOMParser',{ configurable:true, value:DOMParser });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis,'DOMParser',previous);
    else Reflect.deleteProperty(globalThis,'DOMParser');
  });
  const deck = openPresentation(presentation(), 'sample.pptm');
  assert.equal(deck.count, 2);
  const page = deck.page(0);
  assert.deepEqual(page.text, ['封面 <script>']);
  assert.equal(page.items[0].x, 10);
  assert.equal(page.items[0].w, 100);
  assert.deepEqual([...page.images.keys()], ['ppt/media/image1.png']);
  const bigImage = new Uint8Array(1024*1024+1);
  bigImage.set([137,80,78,71,13,10,26,10]);
  const big = openPresentation(presentation({'ppt/media/image1.png':bigImage}), 'images.pptx');
  assert.equal(big.page(0,true).images.size,0);
  assert.equal(big.page(0).images.size,1);
  assert.equal(page.partial, true);
  assert.deepEqual(deck.page(1).text, ['last']);
  const missingLayout = presentation({ 'ppt/slideLayouts/slideLayout1.xml':strToU8('<bad/>') });
  assert.deepEqual(openPresentation(missingLayout, 'test.ppsx').page(0).text, page.text);
  const bad = openPresentation(presentation({'ppt/slides/slide2.xml':strToU8('<!DOCTYPE foo><sld/>')}), 'bad.pptx');
  assert.throws(() => bad.page(0));
  assert.deepEqual(bad.page(1).text, ['last']);
  assert.throws(() => openPresentation(presentation({'ppt/presentation.xml':new Uint8Array(6*1024*1024+1)}), 'bad.pptx'));
  const odp = openPresentation(zipSync({'content.xml':strToU8('<document-content><body><presentation>' +
    '<page><p>public</p><notes><p>private</p></notes></page><page><p>two</p></page>' +
    '</presentation></body></document-content>')}),'test.odp');
  assert.equal(odp.count, 2);
  assert.deepEqual(odp.page(0).text, ['public']);
  assert.deepEqual(odp.page(1).text, ['two']);
});

test('invalid, truncated or cyclic binary decks fail without scanning arbitrary strings', () => {
  const data = Buffer.alloc(512*4);
  assert.throws(() => openPresentation(data, 'bad.ppt'));
  data.writeUInt32BE(0xd0cf11e0);
  data.writeUInt32BE(0xa1b11ae1,4);
  data.writeUInt16LE(9,30);
  data.writeUInt16LE(6,32);
  data.writeUInt32LE(1,44);
  data.writeUInt32LE(1,48);
  data.writeUInt32LE(1,512+4);
  assert.throws(() => openPresentation(data,'cyclic.ppt'), /presentation_invalid/);
});
