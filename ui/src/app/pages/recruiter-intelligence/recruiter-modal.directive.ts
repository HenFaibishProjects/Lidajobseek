import { AfterViewInit, Directive, ElementRef, inject } from '@angular/core';

@Directive({ selector: 'dialog[recruiterModal]', standalone: true })
export class RecruiterModalDirective implements AfterViewInit {
  private readonly element = inject<ElementRef<HTMLDialogElement>>(ElementRef);

  ngAfterViewInit() {
    const dialog = this.element.nativeElement;
    if (!dialog.open) dialog.showModal();
  }
}
