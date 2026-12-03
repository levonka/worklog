import { TestBed } from '@angular/core/testing';
import { FrameViewer } from './frame-viewer';

describe('FrameViewer', () => {
  async function render(caption: string): Promise<HTMLElement> {
    const fixture = TestBed.createComponent(FrameViewer);
    fixture.componentRef.setInput('src', '/api/call-frame?call=k1&file=f1.jpg');
    fixture.componentRef.setInput('caption', caption);
    document.body.append(fixture.nativeElement);
    await fixture.whenStable();
    return fixture.nativeElement;
  }

  afterEach(() => {
    TestBed.resetTestingModule();
    document.body.replaceChildren();
  });

  it('назван по подписи, фокус на «Закрыть»', async () => {
    const host = await render('схема старта');
    expect(host.getAttribute('aria-label')).toBe('Кадр: схема старта');
    expect(document.activeElement).toBe(host.querySelector('.frv__close'));
    TestBed.resetTestingModule();
    expect((await render('')).getAttribute('aria-label')).toBe('Кадр');
  });

  it('пропавший файл — надпись вместо битой картинки', async () => {
    const host = await render('схема');
    host.querySelector('img')?.dispatchEvent(new Event('error'));
    TestBed.tick();
    expect(host.querySelector('img')).toBeNull();
    expect(host.querySelector('.frv__missing')?.textContent).toContain('Кадр не найден');
  });
});
