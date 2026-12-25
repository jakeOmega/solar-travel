#include <stdio.h>
double kepler_period(double a, double mu);
int main(void) { printf("%.17g days\n", kepler_period(1.495978707e8, 1.32712440041279419e11) / 86400); return 0; }
