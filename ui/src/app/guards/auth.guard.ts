import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { AuthService } from '../services/auth.service';

export const AuthGuard: CanActivateFn = (_route, state) => {
  const authService = inject(AuthService);
  const router = inject(Router);

  if (authService.isAuthenticated()) {
    return true;
  }

  const target = router.parseUrl(state.url);
  const path = target.root.children['primary']?.segments.map((segment) => segment.path).join('/') ?? '';
  const handoff = path === '' || path === 'intelligence' ? target.queryParamMap.get('handoff') : null;
  return router.createUrlTree(['/login'], {
    queryParams: handoff !== null ? { handoff } : {},
  });
};
