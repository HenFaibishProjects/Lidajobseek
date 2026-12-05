import { inject } from '@angular/core';
import { ActivatedRouteSnapshot, Router, Routes } from '@angular/router';
import { ProcessListComponent } from './pages/process-list/process-list.component';
import { ProcessCreateComponent } from './pages/process-create/process-create.component';
import { ProcessDetailsComponent } from './pages/process-details/process-details.component';
import { InteractionCreateComponent } from './pages/interaction-create/interaction-create.component';
import { ReviewCreateComponent } from './pages/review-create/review-create.component';
import { ProcessEditComponent } from './pages/process-edit/process-edit.component';
import { InteractionEditComponent } from './pages/interaction-edit/interaction-edit.component';
import { ReviewEditComponent } from './pages/review-edit/review-edit.component';
import { AnalyticsComponent } from './pages/analytics/analytics.component';
import { CoachHubComponent } from './pages/coach-hub/coach-hub.component';
import { DecisionBoardComponent } from './pages/decision-board/decision-board.component';
import { CalendarComponent } from './pages/calendar/calendar.component';
import { ScheduleInterviewComponent } from './pages/schedule-interview/schedule-interview.component';
import { LoginComponent } from './pages/login/login.component';
import { PricingComponent } from './pages/pricing/pricing.component';
import { AuthGuard } from './guards/auth.guard';
import { GuestGuard } from './guards/guest.guard';
import { ProfileComponent } from './pages/profile/profile.component';
import { ProfileCvComponent } from './pages/profile-cv/profile-cv.component';
import { PipelineBoardComponent } from './pages/pipeline-board/pipeline-board.component';
import { RecruiterListComponent } from './pages/recruiter-list/recruiter-list.component';
import { RecruiterCreateComponent } from './pages/recruiter-create/recruiter-create.component';
import { RecruiterEditComponent } from './pages/recruiter-edit/recruiter-edit.component';
import { RecruiterDetailsComponent } from './pages/recruiter-details/recruiter-details.component';
import { TemplatesComponent } from './pages/templates/templates.component';
import { MailCoverageComponent } from './pages/mail-coverage/mail-coverage.component';
import { CompanyIntelligenceComponent } from './pages/company-intelligence/company-intelligence.component';

export const routes: Routes = [
    { path: 'login', component: LoginComponent, canActivate: [GuestGuard] },
    { path: 'pricing', component: PricingComponent },
    {
        path: '',
        canActivate: [AuthGuard],
        children: [
            {
                path: '',
                component: ProcessListComponent,
                runGuardsAndResolvers: 'paramsOrQueryParamsChange',
                canActivate: [(route: ActivatedRouteSnapshot) => {
                    const handoff = route.queryParamMap.get('handoff');
                    return handoff === null || inject(Router).createUrlTree(['/intelligence'], {
                        queryParams: { handoff },
                    });
                }],
            },
            { path: 'analytics', component: AnalyticsComponent },
            { path: 'decision-board', component: DecisionBoardComponent },
            { path: 'coach-hub', component: CoachHubComponent },
            { path: 'calendar', component: CalendarComponent },
            { path: 'contact-history', loadComponent: () => import('./pages/contact-history/contact-history.component').then(m => m.ContactHistoryComponent) },
            { path: 'mail-coverage', component: MailCoverageComponent },
            { path: 'intelligence', component: CompanyIntelligenceComponent },
            { path: 'recruiter-intelligence', loadComponent: () => import('./pages/recruiter-intelligence/recruiter-intelligence.component').then(m => m.RecruiterIntelligenceComponent) },
            { path: 'schedule-interview', component: ScheduleInterviewComponent },
            { path: 'pipeline', component: PipelineBoardComponent },
            { path: 'profile', component: ProfileComponent },
            { path: 'profile/cv', component: ProfileCvComponent },
            { path: 'recruiters', component: RecruiterListComponent },
            { path: 'recruiters/new', component: RecruiterCreateComponent },
            { path: 'recruiters/:id', component: RecruiterDetailsComponent },
            { path: 'recruiters/:id/edit', component: RecruiterEditComponent },
            { path: 'templates', component: TemplatesComponent },
            {
                path: 'instructions',
                loadComponent: () => import('./pages/instructions/instructions.component').then(m => m.InstructionsComponent)
            },
            { path: 'new', component: ProcessCreateComponent },
            { path: 'process/:id', component: ProcessDetailsComponent },
            { path: 'process/:id/edit', component: ProcessEditComponent },
            { path: 'process/:id/interaction/new', component: InteractionCreateComponent },
            { path: 'process/:pid/interaction/:id/edit', component: InteractionEditComponent },
            { path: 'process/:id/review/new', component: ReviewCreateComponent },
            { path: 'process/:pid/review/:id/edit', component: ReviewEditComponent },
            { path: 'process/:id/interaction/:iid/reflection/new', component: ReviewCreateComponent },
            { path: 'process/:pid/interaction/:iid/reflection/:id/edit', component: ReviewEditComponent }
        ]
    }
];
