import { bootstrapApplication } from '@angular/platform-browser';
import { appConfig } from './app/app.config';
import { App } from './app/app';
import { announceTopBar } from './app/core/window-shell';

announceTopBar(window);

bootstrapApplication(App, appConfig)
  .catch((err) => console.error(err));
